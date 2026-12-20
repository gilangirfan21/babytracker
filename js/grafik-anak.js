import { db, requireAuth } from './db.js';
import { renderNav } from './nav.js';
import { loadChildContext, childLabel, countUsg, renderPhaseTabs } from './children.js';
import {
  INDICATORS,
  CURVE_Z,
  SEX_OPTIONS,
  assessIndicator,
  assessmentAgeDays,
  curveSeries,
  tableFor,
  adjustedLength,
  isPreterm,
  formatAge,
  formatDate,
  todayISO,
  daysBetween,
  weightTrend,
  MAX_AGE_DAYS,
} from './child-growth.js';
import { escapeHtml, toneBadge, toneText, formatNumber } from './ui.js';

const tabsEl = document.getElementById('tabs');
const rangeEl = document.getElementById('range');
const chartEl = document.getElementById('chart');
const titleEl = document.getElementById('chart-title');
const subtitleEl = document.getElementById('chart-subtitle');
const interpretationEl = document.getElementById('interpretation');
const tableEl = document.getElementById('table-view');
const correctedEl = document.getElementById('corrected');

const DAYS_PER_MONTH = 30.4375;
const VIEW_W = 640;
const VIEW_H = 380;
const PAD = { top: 16, right: 40, bottom: 40, left: 44 };
const PLOT_W = VIEW_W - PAD.left - PAD.right;
const PLOT_H = VIEW_H - PAD.top - PAD.bottom;

const AGE_RANGES = [
  { id: '0-6', label: '0–6 bulan', from: 0, to: 6 },
  { id: '0-12', label: '0–12 bulan', from: 0, to: 12 },
  { id: '0-24', label: '0–2 tahun', from: 0, to: 24 },
  { id: '24-60', label: '2–5 tahun', from: 24, to: 60 },
  { id: '0-60', label: '0–5 tahun', from: 0, to: 60 },
];
const WFL_RANGES = [
  { id: 'wfl', label: '0–2 tahun (panjang)', under2: true },
  { id: 'wfh', label: '2–5 tahun (tinggi)', under2: false },
];

let child = null;
let rows = [];
let state = { indicator: 'wfa', range: null };

const round = (n) => Math.round(n * 100) / 100;

function niceStep(span, target) {
  const rough = span / target;
  const mag = Math.pow(10, Math.floor(Math.log10(rough)));
  return [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= rough) || 10 * mag;
}

function corrected() {
  return correctedEl.checked;
}

function ageDaysOf(row) {
  return assessmentAgeDays(child, row.measurement_date, { corrected: corrected() });
}

// ---------------------------------------------------------------------------
// Controls

function defaultAgeRange() {
  const months = daysBetween(child.birth_date, todayISO()) / DAYS_PER_MONTH;
  if (months <= 5) return '0-6';
  if (months <= 11) return '0-12';
  if (months <= 23) return '0-24';
  return '24-60';
}

function rangeOptions() {
  return state.indicator === 'wfl' ? WFL_RANGES : AGE_RANGES;
}

function renderControls() {
  tabsEl.innerHTML = Object.entries(INDICATORS)
    .map(([key, ind]) => {
      const active = key === state.indicator;
      return `<button type="button" role="tab" aria-selected="${active}" data-tab="${key}"
        class="rounded-full border px-4 py-1.5 text-sm transition ${
          active
            ? 'border-orange-500 bg-orange-500 text-neutral-950'
            : 'border-neutral-200 text-neutral-600 hover:border-orange-500 hover:text-orange-500 dark:border-neutral-800 dark:text-neutral-400'
        }">${ind.short}</button>`;
    })
    .join('');

  rangeEl.innerHTML = rangeOptions()
    .map((r) => `<option value="${r.id}" ${r.id === state.range ? 'selected' : ''}>${r.label}</option>`)
    .join('');
}

// ---------------------------------------------------------------------------
// Data for the current view

function pointsFor(indicator, range) {
  return rows
    .map((row) => {
      const a = assessIndicator(indicator, child, row, { corrected: corrected() });
      if (!a) return null;
      const ageDays = ageDaysOf(row);
      if (indicator === 'wfl') {
        if ((ageDays < 731) !== range.under2) return null;
        return { row, a, x: a.x, y: a.value };
      }
      // Plot length on the table's own basis (lying < 2 y, standing after).
      const y = indicator === 'lhfa' ? adjustedLength(row.length_cm, row.length_position, ageDays) : a.value;
      return { row, a, x: ageDays, y };
    })
    .filter(Boolean)
    .sort((p, q) => p.x - q.x);
}

function xDomain(indicator, range, points) {
  if (indicator !== 'wfl') {
    return { x0: range.from * DAYS_PER_MONTH, x1: Math.min(range.to * DAYS_PER_MONTH, MAX_AGE_DAYS) };
  }
  const table = tableFor('wfl', child.sex, range.under2 ? 0 : 731);
  const tMin = table[0][0];
  const tMax = table[table.length - 1][0];
  if (!points.length) return { x0: tMin, x1: tMax };
  let x0 = Math.max(tMin, Math.floor(points[0].x - 5));
  let x1 = Math.min(tMax, Math.ceil(points[points.length - 1].x + 5));
  while (x1 - x0 < 20 && (x0 > tMin || x1 < tMax)) {
    if (x0 > tMin) x0--;
    if (x1 < tMax) x1++;
  }
  return { x0, x1 };
}

// ---------------------------------------------------------------------------
// Chart

function renderChart() {
  const indicator = state.indicator;
  const ind = INDICATORS[indicator];
  const range = rangeOptions().find((r) => r.id === state.range);
  const allPoints = pointsFor(indicator, range);
  const { x0, x1 } = xDomain(indicator, range, allPoints);
  const points = allPoints.filter((p) => p.x >= x0 - 0.5 && p.x <= x1 + 0.5);

  // For wfl the curve table is fixed by the range; for the others it follows age.
  const curves = curveSeries(indicator, child.sex, x0, x1, { ageDays: range.under2 === false ? 731 : 0, steps: 160 });
  if (!curves.length) {
    chartEl.innerHTML = '<p class="text-sm text-neutral-500">Tidak ada data referensi untuk rentang ini.</p>';
    return;
  }

  const values = [...curves.flatMap((c) => [c.values[0], c.values[4]]), ...points.map((p) => p.y)];
  const spread = Math.max(...values) - Math.min(...values) || 1;
  const lo = Math.max(0, Math.min(...values) - spread * 0.04);
  const hi = Math.max(...values) + spread * 0.04;

  const xOf = (x) => PAD.left + ((x - x0) / (x1 - x0)) * PLOT_W;
  const yOf = (y) => PAD.top + PLOT_H - ((y - lo) / (hi - lo)) * PLOT_H;
  const path = (i) => curves.map((c) => `${round(xOf(c.x))},${round(yOf(c.values[i]))}`).join(' L');
  const area = (a, b) =>
    `M${path(a)} L${curves
      .slice()
      .reverse()
      .map((c) => `${round(xOf(c.x))},${round(yOf(c.values[b]))}`)
      .join(' L')} Z`;

  // Y grid.
  const yStep = niceStep(hi - lo, 6);
  let yGrid = '';
  for (let v = Math.ceil(lo / yStep) * yStep; v <= hi; v += yStep) {
    const y = round(yOf(v));
    yGrid += `<line class="viz-grid" x1="${PAD.left}" y1="${y}" x2="${PAD.left + PLOT_W}" y2="${y}" />
      <text class="viz-tick" x="${PAD.left - 8}" y="${y + 3.5}" text-anchor="end">${formatNumber(v, 1)}</text>`;
  }

  // X ticks: months (age charts) or cm (weight-for-length).
  let xTicks = '';
  let xTitle;
  if (indicator === 'wfl') {
    xTitle = range.under2 ? 'Panjang badan (cm)' : 'Tinggi badan (cm)';
    const step = niceStep(x1 - x0, 8);
    for (let v = Math.ceil(x0 / step) * step; v <= x1; v += step) {
      xTicks += `<text class="viz-tick" x="${round(xOf(v))}" y="${PAD.top + PLOT_H + 16}" text-anchor="middle">${formatNumber(v, 1)}</text>`;
    }
  } else {
    xTitle = corrected() && isPreterm(child) ? 'Umur koreksi (bulan)' : 'Umur (bulan)';
    const span = range.to - range.from;
    const step = span <= 6 ? 1 : span <= 12 ? 2 : span <= 24 ? 3 : 6;
    for (let m = range.from; m <= range.to; m += step) {
      const x = round(xOf(Math.min(m * DAYS_PER_MONTH, x1)));
      xTicks += `<line class="viz-grid" x1="${x}" y1="${PAD.top}" x2="${x}" y2="${PAD.top + PLOT_H}" />
        <text class="viz-tick" x="${x}" y="${PAD.top + PLOT_H + 16}" text-anchor="middle">${m}</text>`;
    }
  }

  const last = curves[curves.length - 1];
  const curveLabels = CURVE_Z.map(
    (c, i) =>
      `<text class="viz-curve-label${c.z === 0 ? ' is-median' : ''}" x="${PAD.left + PLOT_W + 4}" y="${round(yOf(last.values[i])) + 3}">${c.label}</text>`
  ).join('');

  const series = points.map((p) => `${round(xOf(p.x))},${round(yOf(p.y))}`).join(' ');
  const dots = points
    .map((p) => {
      const tip = [
        formatDate(p.row.measurement_date),
        `Umur ${formatAge(child.birth_date, p.row.measurement_date)}`,
        `${formatNumber(p.a.value)} ${ind.unit} · ${p.a.percentile} · ${p.a.status}`,
      ].join('\n');
      return `<circle class="viz-dot" cx="${round(xOf(p.x))}" cy="${round(yOf(p.y))}" r="5"><title>${escapeHtml(tip)}</title></circle>`;
    })
    .join('');

  chartEl.innerHTML = `
    <svg viewBox="0 0 ${VIEW_W} ${VIEW_H}" class="viz-svg" role="img"
      aria-label="Grafik ${escapeHtml(ind.label)} dibanding kurva WHO P3 sampai P97">
      ${yGrid}
      <path class="viz-outer" d="${area(0, 4)}" />
      <path class="viz-inner" d="${area(1, 3)}" />
      ${[0, 1, 3, 4].map((i) => `<polyline class="viz-curve" points="${path(i).replace(/ L/g, ' ')}" />`).join('')}
      <polyline class="viz-median" points="${path(2).replace(/ L/g, ' ')}" />
      <line class="viz-axis" x1="${PAD.left}" y1="${PAD.top + PLOT_H}" x2="${PAD.left + PLOT_W}" y2="${PAD.top + PLOT_H}" />
      ${xTicks}
      <text class="viz-tick" x="${PAD.left + PLOT_W / 2}" y="${VIEW_H - 4}" text-anchor="middle">${xTitle}</text>
      <text class="viz-tick" x="${PAD.left - 34}" y="${PAD.top - 4}" text-anchor="start">${ind.unit}</text>
      ${curveLabels}
      ${points.length > 1 ? `<polyline class="viz-line" points="${series}" />` : ''}
      ${dots}
    </svg>`;

  titleEl.textContent = `${ind.short} · ${ind.label}`;
  subtitleEl.textContent = `Kurva WHO ${SEX_OPTIONS[child.sex].toLowerCase()} · ${points.length} titik di rentang ini`;
  renderInterpretation(indicator, allPoints);
}

function renderInterpretation(indicator, points) {
  if (!points.length) {
    interpretationEl.innerHTML =
      indicator === 'wfl'
        ? 'Belum ada pengukuran berat + panjang/tinggi di rentang ini.'
        : 'Belum ada data untuk indikator ini.';
    return;
  }

  const lastPoint = points.reduce((a, b) => (a.row.measurement_date > b.row.measurement_date ? a : b));
  const a = lastPoint.a;
  let text = `Terakhir ${formatDate(lastPoint.row.measurement_date)}: <strong>${formatNumber(a.value)} ${a.unit}</strong>, ${a.percentile} ${toneBadge(a.tone, a.status)}`;

  const byDate = points.slice().sort((p, q) => p.row.measurement_date.localeCompare(q.row.measurement_date));
  if (byDate.length >= 2) {
    const dz = byDate[byDate.length - 1].a.z - byDate[byDate.length - 2].a.z;
    if (Math.abs(dz) < 0.67) text += '<br />Mengikuti alur kurvanya dengan baik 👍';
    else if (dz < 0) text += `<br /><span class="${toneText('warn')}">Turun cukup jauh dari pengukuran sebelumnya, perhatikan tren berikutnya.</span>`;
    else text += '<br />Naik cukup jauh dari pengukuran sebelumnya.';
  }

  if (indicator === 'wfa') {
    const trend = weightTrend(child, rows);
    if (trend) text += `<br /><span class="${toneText(trend.tone)}">${escapeHtml(trend.text)}</span>`;
  }
  interpretationEl.innerHTML = text;
}

function renderTable() {
  if (!rows.length) {
    tableEl.innerHTML = '<p class="text-sm text-neutral-500">Belum ada data.</p>';
    return;
  }
  const body = rows
    .flatMap((row) =>
      Object.keys(INDICATORS)
        .map((key) => assessIndicator(key, child, row, { corrected: corrected() }))
        .filter(Boolean)
        .map(
          (a) => `
          <tr class="border-t border-neutral-200 dark:border-neutral-800">
            <td class="py-2 pr-4 text-neutral-500">${formatDate(row.measurement_date, 'short')}</td>
            <td class="py-2 pr-4">${formatAge(child.birth_date, row.measurement_date)}</td>
            <td class="py-2 pr-4">${a.short}</td>
            <td class="py-2 pr-4 tabular-nums">${formatNumber(a.value)} ${a.unit}</td>
            <td class="py-2 pr-4 tabular-nums">${a.percentile}</td>
            <td class="py-2 pr-4 tabular-nums">${a.z.toFixed(2)}</td>
            <td class="py-2 ${toneText(a.tone)}">${a.status}</td>
          </tr>`
        )
    )
    .join('');

  tableEl.innerHTML = `
    <div class="overflow-x-auto">
      <table class="w-full min-w-[36rem] text-left text-xs">
        <thead class="text-neutral-500">
          <tr>
            <th class="py-2 pr-4 font-medium">Tanggal</th><th class="py-2 pr-4 font-medium">Umur</th>
            <th class="py-2 pr-4 font-medium">Indikator</th><th class="py-2 pr-4 font-medium">Nilai</th>
            <th class="py-2 pr-4 font-medium">Persentil</th><th class="py-2 pr-4 font-medium">Z-score</th>
            <th class="py-2 font-medium">Status</th>
          </tr>
        </thead>
        <tbody class="text-neutral-700 dark:text-neutral-300">${body}</tbody>
      </table>
    </div>`;
}

function render() {
  renderControls();
  renderChart();
  renderTable();
}

requireAuth().then(async (session) => {
  if (!session) return;
  const { children, active } = await loadChildContext();
  renderNav('grafik-anak', session.user.email, { children, activeChild: active });

  if (!active || active.status !== 'born') {
    document.getElementById('no-child').classList.remove('hidden');
    return;
  }
  child = active;
  renderPhaseTabs('growth', await countUsg(child.id), { growthHref: 'grafik-anak.html', pregnancyHref: 'grafik.html' });

  const { data, error } = await db
    .from('child_measurements')
    .select('*')
    .eq('child_id', child.id)
    .order('measurement_date', { ascending: true });
  if (error) {
    document.getElementById('no-child').textContent = `Gagal memuat data: ${error.message}`;
    document.getElementById('no-child').classList.remove('hidden');
    return;
  }
  rows = data || [];

  document.getElementById('page-title').textContent = `Kurva ${childLabel(child)}`;
  document.getElementById('content').classList.remove('hidden');
  if (isPreterm(child)) {
    const toggle = document.getElementById('corrected-toggle');
    toggle.classList.remove('hidden');
    toggle.classList.add('flex');
  }

  state.range = defaultAgeRange();
  render();

  tabsEl.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-tab]');
    if (!tab || tab.dataset.tab === state.indicator) return;
    const wasWfl = state.indicator === 'wfl';
    state.indicator = tab.dataset.tab;
    if (state.indicator === 'wfl') {
      state.range = daysBetween(child.birth_date, todayISO()) < 731 ? 'wfl' : 'wfh';
    } else if (wasWfl) {
      state.range = defaultAgeRange();
    }
    render();
  });
  rangeEl.addEventListener('change', () => {
    state.range = rangeEl.value;
    renderChart();
  });
  correctedEl.addEventListener('change', render);
});
