// Pumping page: log expressed breast milk (left / right ml), see today's total
// against an optional manual target, and a history chart + per-day list.
// Tables: supabase/pumping.sql (pumping_settings, pumping_logs).

import { db, requireAuth } from './db.js';
import { renderNav } from './nav.js';
import { loadChildContext, childLabel } from './children.js';
import { todayISO } from './child-growth.js';
import { escapeHtml, styleInputs, statusSetter } from './ui.js';
import { initDatePickers, setDateValue } from './datepicker.js';
import { confirmDialog, alertDialog } from './dialog.js';

const $ = (id) => document.getElementById(id);

const BACK_DAYS = 30; // how far back a session may be logged (RLS allows 31)
const MAX_RANGE_DAYS = 62;
const FEEDS_PER_DAY = 8;

const form = $('pump-form');
const targetForm = $('target-form');
const showStatus = statusSetter($('pump-status'));
const showTargetStatus = statusSetter($('target-status'));

let session = null;
let child = null;
let target = null; // ml per day, or null
let editing = null; // pumping_logs row being edited
let todayLogs = [];
let listLogs = [];
let listPrev = null; // last session before the listed day, for the first row's difference

// ---------------------------------------------------------------------------
// Dates (all local time)

const pad = (n) => String(n).padStart(2, '0');
const isoOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hhmmOf = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const startOf = (iso) => new Date(`${iso}T00:00:00`);

function shiftISO(iso, days) {
  const d = startOf(iso);
  d.setDate(d.getDate() + days);
  return isoOf(d);
}

function daysBetweenISO(from, to) {
  return Math.round((startOf(to) - startOf(from)) / 86400000);
}

const WEEKDAY = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

// ---------------------------------------------------------------------------
// Numbers

const total = (log) => (Number(log.left_ml) || 0) + (Number(log.right_ml) || 0);
const SIDES = [
  { key: 'left', label: 'Kiri' },
  { key: 'right', label: 'Kanan' },
];
// A side pumped after DBF while the baby was already satisfied is surplus (stok).
const sideStock = (log, side) =>
  log[`${side}_timing`] === 'after_dbf' && log[`${side}_satisfied`] === true ? Number(log[`${side}_ml`]) || 0 : 0;
const stockOf = (log) => sideStock(log, 'left') + sideStock(log, 'right');
const num = (n) => Math.round(Number(n) || 0).toLocaleString('id-ID');
const ml = (n) => `${num(n)} ml`;

function sideCondition(log, side) {
  if (log[`${side}_timing`] !== 'after_dbf') return 'sebelum DBF';
  if (log[`${side}_satisfied`] === true) return 'sesudah DBF (puas)';
  if (log[`${side}_satisfied`] === false) return 'sesudah DBF (belum puas)';
  return 'sesudah DBF';
}

// "Kiri sebelum DBF · Kanan sesudah DBF (puas)"; sides not pumped are left out.
function conditionLabel(log) {
  const used = SIDES.filter((s) => Number(log[`${s.key}_ml`]) > 0);
  const parts = used.map((s) => ({ label: s.label, text: sideCondition(log, s.key) }));
  if (parts.length === 2 && parts[0].text === parts[1].text) return `Kiri & kanan ${parts[0].text}`;
  return parts.map((p) => `${p.label} ${p.text}`).join(' · ');
}

// ---------------------------------------------------------------------------
// Data

function missingTables(error) {
  return /pumping_|schema cache|does not exist|relation/i.test(error?.message || '');
}

function fail(error) {
  const box = $('setup-error');
  box.textContent = missingTables(error)
    ? 'Tabel pumping belum ada. Jalankan supabase/pumping.sql di Supabase SQL Editor.'
    : `Gagal memuat: ${error?.message || error}`;
  box.classList.remove('hidden');
  $('content').classList.add('hidden');
}

/** The last session before a day (local 00:00), or null. */
async function fetchPrevious(dayISO) {
  const { data, error } = await db
    .from('pumping_logs')
    .select('*')
    .eq('child_id', child.id)
    .lt('pumped_at', startOf(dayISO).toISOString())
    .order('pumped_at', { ascending: false })
    .limit(1);
  if (error) throw error;
  return (data || [])[0] || null;
}

/** Sessions with pumped_at in [fromISO 00:00, toISO 24:00) local time. */
async function fetchLogs(fromISO, toISO) {
  const { data, error } = await db
    .from('pumping_logs')
    .select('*')
    .eq('child_id', child.id)
    .gte('pumped_at', startOf(fromISO).toISOString())
    .lt('pumped_at', startOf(shiftISO(toISO, 1)).toISOString())
    .order('pumped_at');
  if (error) throw error;
  return data || [];
}

async function loadTarget() {
  const { data, error } = await db.from('pumping_settings').select('target_ml').eq('child_id', child.id).maybeSingle();
  if (error) throw error;
  target = data && Number(data.target_ml) > 0 ? Number(data.target_ml) : null;
}

// ---------------------------------------------------------------------------
// Today

function encouragement(sum, sessions) {
  if (!sessions) return 'Belum ada sesi hari ini. Pelan-pelan saja, yang penting mulai 🌱';
  if (target) {
    const pct = (sum / target) * 100;
    if (pct >= 100) return 'Target hari ini tercapai, keren banget! 🎉';
    if (pct >= 80) return 'Sedikit lagi sampai target ✨';
    if (pct >= 40) return 'Sudah lumayan jauh, pertahankan ritmenya 👍';
    return 'Semangat! Setiap tetes tetap berarti buat si kecil 💪';
  }
  if (sessions >= 3) return 'Konsisten banget hari ini, mantap 👏';
  return 'Awal yang bagus, lanjutkan sesuai ritme tubuhmu 💪';
}

function renderSummary() {
  const sum = todayLogs.reduce((t, l) => t + total(l), 0);
  const left = todayLogs.reduce((t, l) => t + (Number(l.left_ml) || 0), 0);
  const right = todayLogs.reduce((t, l) => t + (Number(l.right_ml) || 0), 0);
  const stock = todayLogs.reduce((t, l) => t + stockOf(l), 0);
  const pct = target ? Math.min(100, Math.round((sum / target) * 100)) : 0;

  const details = [`${todayLogs.length} sesi`, `Kiri ${num(left)}`, `Kanan ${num(right)}`];
  if (stock) details.push(`<span class="text-emerald-600 dark:text-emerald-400">${ml(stock)} jadi stok</span>`);

  $('summary').innerHTML = `
    <p class="tabular-nums">
      <span class="text-5xl font-semibold tracking-tight text-neutral-900 dark:text-white">${num(sum)}</span>
      <span class="text-lg text-neutral-500">${target ? `/ ${ml(target)}` : 'ml'}</span>
    </p>
    ${
      target
        ? `<div class="mt-3 h-2 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
             <div class="h-full rounded-full ${pct >= 100 ? 'bg-emerald-500' : 'bg-orange-500'}" style="width:${pct}%"></div>
           </div>`
        : ''
    }
    <p class="mt-3 text-sm tabular-nums text-neutral-600 dark:text-neutral-400">${details.join(' &middot; ')}</p>
    <p class="mt-1 text-sm text-neutral-700 dark:text-neutral-300">${encouragement(sum, todayLogs.length)}</p>`;

  $('target-toggle').textContent = target ? 'Ubah target' : 'Atur target';
  const hint = $('per-feed-hint');
  hint.classList.toggle('hidden', !target);
  if (target) {
    hint.innerHTML = `Sekali minum &plusmn;<b>${ml(target / FEEDS_PER_DAY)}</b> (target ${ml(target)} &divide; ${FEEDS_PER_DAY} sesi)`;
  }
}

async function loadToday() {
  const today = todayISO();
  todayLogs = await fetchLogs(today, today);
  renderSummary();
}

// ---------------------------------------------------------------------------
// Target

function openTargetForm(open) {
  targetForm.classList.toggle('hidden', !open);
  if (!open) return;
  targetForm.elements.target_ml.value = target ?? '';
  $('target-clear').classList.toggle('hidden', !target);
  showTargetStatus('');
  targetForm.elements.target_ml.focus();
}

async function saveTarget(value) {
  const { error } = await db
    .from('pumping_settings')
    .upsert({ child_id: child.id, target_ml: value, updated_at: new Date().toISOString() }, { onConflict: 'child_id' });
  if (error) {
    showTargetStatus(`Gagal menyimpan: ${error.message}`, 'error');
    return;
  }
  target = value;
  openTargetForm(false);
  renderSummary();
  await loadRange();
}

async function handleTargetSubmit(event) {
  event.preventDefault();
  const raw = targetForm.elements.target_ml.value.trim();
  if (!raw) return saveTarget(null);
  const value = Number(raw);
  if (!(value > 0 && value <= 5000)) {
    showTargetStatus('Isi angka 1–5000 ml, atau kosongkan untuk tanpa target.', 'error');
    return;
  }
  await saveTarget(Math.round(value));
}

// ---------------------------------------------------------------------------
// Log form

const radio = (name) => form.querySelector(`input[name="${name}"]:checked`)?.value;
function setRadio(name, value) {
  const input = form.querySelector(`input[name="${name}"][value="${value}"]`);
  if (input) input.checked = true;
}

function applyVisibility() {
  const other = radio('when') === 'other';
  $('when-fields').classList.toggle('hidden', !other);
  let anyAfter = false;
  for (const { key } of SIDES) {
    const after = radio(`${key}_timing`) === 'after_dbf';
    $(`${key}-satisfied`).classList.toggle('hidden', !after);
    anyAfter ||= after;
  }
  $('signs-box').classList.toggle('hidden', !anyAfter);
}

function fillNowIfEmpty() {
  if (!form.elements.pump_date.value) setDateValue(form.elements.pump_date, todayISO());
  if (!form.elements.pump_time.value) form.elements.pump_time.value = hhmmOf(new Date());
}

function resetForm() {
  editing = null;
  form.reset();
  setDateValue(form.elements.pump_date, '');
  form.elements.pump_time.value = '';
  $('form-title').textContent = 'Catat sesi pumping';
  $('pump-submit').textContent = 'Simpan sesi';
  $('pump-cancel').classList.add('hidden');
  applyVisibility();
}

function openEdit(log) {
  editing = log;
  const at = new Date(log.pumped_at);
  form.elements.left_ml.value = Number(log.left_ml) || '';
  form.elements.right_ml.value = Number(log.right_ml) || '';
  setRadio('when', 'other');
  setDateValue(form.elements.pump_date, isoOf(at));
  form.elements.pump_time.value = hhmmOf(at);
  for (const { key } of SIDES) {
    setRadio(`${key}_timing`, log[`${key}_timing`] || 'before_dbf');
    setRadio(`${key}_satisfied`, log[`${key}_satisfied`] === false ? 'no' : 'yes');
  }
  $('form-title').textContent = 'Edit sesi pumping';
  $('pump-submit').textContent = 'Simpan perubahan';
  $('pump-cancel').classList.remove('hidden');
  showStatus('');
  applyVisibility();
  $('form-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/** Payload from the form, or an error message. */
function readForm() {
  const read = (name) => {
    const raw = form.elements[name].value.trim();
    return raw === '' ? 0 : Number(raw);
  };
  const left = read('left_ml');
  const right = read('right_ml');
  if (![left, right].every((v) => Number.isFinite(v) && v >= 0)) return { error: 'Isi jumlah ml dengan angka.' };
  if (left >= 1000 || right >= 1000) return { error: 'Jumlah per sisi maksimal 999 ml.' };
  if (left + right <= 0) return { error: 'Isi hasil kiri atau kanan (minimal salah satu).' };

  let at = new Date();
  if (radio('when') === 'other') {
    const date = form.elements.pump_date.value;
    const time = form.elements.pump_time.value;
    if (!date || !time) return { error: 'Pilih tanggal dan jam pumping.' };
    at = new Date(`${date}T${time}:00`);
    if (Number.isNaN(at.getTime())) return { error: 'Tanggal atau jam belum valid.' };
    if (at.getTime() > Date.now() + 60 * 1000) return { error: 'Jam pumping tidak boleh di masa depan.' };
    if (at < startOf(shiftISO(todayISO(), -BACK_DAYS))) return { error: `Paling jauh ${BACK_DAYS} hari ke belakang.` };
  }

  const payload = { left_ml: left, right_ml: right, pumped_at: at.toISOString() };
  for (const { key } of SIDES) {
    // A side that wasn't pumped carries no condition.
    const pumped = payload[`${key}_ml`] > 0;
    const timing = pumped ? radio(`${key}_timing`) : 'before_dbf';
    payload[`${key}_timing`] = timing;
    payload[`${key}_satisfied`] = timing === 'after_dbf' ? radio(`${key}_satisfied`) === 'yes' : null;
  }
  return { payload };
}

async function handleSubmit(event) {
  event.preventDefault();
  const { payload, error: problem } = readForm();
  if (problem) {
    showStatus(problem, 'error');
    return;
  }

  const button = $('pump-submit');
  button.disabled = true;
  showStatus('Menyimpan...');
  const query = editing
    ? db.from('pumping_logs').update(payload).eq('id', editing.id)
    : db.from('pumping_logs').insert({ ...payload, child_id: child.id, user_id: session.user.id });
  const { error } = await query;
  button.disabled = false;
  if (error) {
    showStatus(`Gagal menyimpan: ${error.message}`, 'error');
    return;
  }

  const wasEditing = Boolean(editing);
  const day = isoOf(new Date(payload.pumped_at));
  resetForm();
  showStatus(wasEditing ? 'Perubahan tersimpan.' : 'Sesi tersimpan. 💧', 'success');
  // Show the day the session landed on.
  setDateValue($('list-day'), day);
  await refreshAll();
}

// ---------------------------------------------------------------------------
// History chart

function niceMax(value) {
  if (value <= 0) return 100;
  const raw = value * 1.15;
  const step = 10 ** Math.floor(Math.log10(raw));
  return Math.ceil(raw / (step / 2)) * (step / 2);
}

function renderChart(from, to, logs) {
  const n = daysBetweenISO(from, to) + 1;
  const days = Array.from({ length: n }, (_, i) => shiftISO(from, i));
  const byDay = Object.fromEntries(days.map((d) => [d, { sum: 0, count: 0 }]));
  logs.forEach((l) => {
    const d = isoOf(new Date(l.pumped_at));
    if (byDay[d]) {
      byDay[d].sum += total(l);
      byDay[d].count += 1;
    }
  });

  const W = 640;
  const H = 260;
  const P = { l: 40, r: 14, t: 26, b: 30 };
  const plotW = W - P.l - P.r;
  const plotH = H - P.t - P.b;
  const maxY = niceMax(Math.max(target || 0, ...days.map((d) => byDay[d].sum)));
  const maxCount = Math.max(1, ...days.map((d) => byDay[d].count));
  const step = plotW / n;
  const x = (i) => P.l + step * (i + 0.5);
  const y = (v) => P.t + plotH - (v / maxY) * plotH;
  const barW = Math.max(4, Math.min(28, step * 0.55));
  const labelEvery = Math.ceil(n / 10);
  const short = n <= 10;

  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((f) => {
      const v = maxY * f;
      return `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" stroke="currentColor" stroke-opacity="0.15" />
        <text x="${P.l - 6}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="currentColor">${num(v)}</text>`;
    })
    .join('');

  const bars = days
    .map((d, i) => {
      const { count } = byDay[d];
      if (!count) return '';
      const h = (count / maxCount) * plotH * 0.45;
      return `<rect x="${x(i) - barW / 2}" y="${P.t + plotH - h}" width="${barW}" height="${h}" rx="3" fill="rgb(16 185 129 / 0.25)" />
        ${barW >= 14 ? `<text x="${x(i)}" y="${P.t + plotH - 5}" text-anchor="middle" font-size="10" font-weight="600" fill="rgb(5 150 105)">${count}&times;</text>` : ''}`;
    })
    .join('');

  const targetLine = target
    ? `<line x1="${P.l}" x2="${W - P.r}" y1="${y(target)}" y2="${y(target)}" stroke="#f97316" stroke-opacity="0.7" stroke-dasharray="6 5" stroke-width="1.5" />
       <text x="${W - P.r}" y="${y(target) - 6}" text-anchor="end" font-size="11" font-weight="600" fill="#f97316">target</text>`
    : '';

  const points = days.map((d, i) => `${x(i)},${y(byDay[d].sum)}`).join(' ');
  const dots = days
    .map((d, i) => {
      const { sum } = byDay[d];
      const label = sum > 0 && n <= 16
        ? `<text x="${x(i)}" y="${y(sum) - 9}" text-anchor="middle" font-size="11" font-weight="600" fill="#f97316">${num(sum)}</text>`
        : '';
      return `<circle cx="${x(i)}" cy="${y(sum)}" r="${n > 31 ? 2.5 : 4}" fill="#f97316" stroke="var(--dp-bg)" stroke-width="2" />${label}`;
    })
    .join('');

  const xLabels = days
    .map((d, i) => {
      if (i % labelEvery && i !== n - 1) return '';
      const date = startOf(d);
      const text = short ? WEEKDAY[date.getDay()] : `${date.getDate()}/${date.getMonth() + 1}`;
      return `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" font-size="11" fill="currentColor">${text}</text>`;
    })
    .join('');

  const empty = !logs.length
    ? `<text x="${P.l + plotW / 2}" y="${P.t + plotH / 2}" text-anchor="middle" font-size="13" fill="currentColor">Belum ada sesi di rentang ini</text>`
    : '';

  $('chart').innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" class="h-auto w-full" role="img" aria-label="Grafik produksi ASI per hari">
      ${grid}${bars}${targetLine}
      <polyline points="${points}" fill="none" stroke="#f97316" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />
      ${dots}${xLabels}${empty}
    </svg>
    <div class="mt-2 flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-xs">
      <span class="flex items-center gap-1.5"><span class="h-0.5 w-4 rounded bg-orange-500"></span>Produksi (ml)</span>
      <span class="flex items-center gap-1.5"><span class="h-3 w-3 rounded-sm bg-emerald-500/25"></span>Frekuensi (&times;/hari)</span>
      ${target ? '<span class="flex items-center gap-1.5"><span class="w-4 border-t-2 border-dashed border-orange-500/70"></span>Target</span>' : ''}
    </div>`;
}

async function loadRange() {
  const from = $('range-from').value;
  const to = $('range-to').value;
  const status = $('range-status');
  const problem = !from || !to
    ? 'Pilih tanggal dari dan sampai.'
    : from > to
      ? 'Tanggal "dari" harus sebelum "sampai".'
      : daysBetweenISO(from, to) + 1 > MAX_RANGE_DAYS
        ? `Rentang maksimal ${MAX_RANGE_DAYS} hari.`
        : '';
  status.textContent = problem;
  status.classList.toggle('hidden', !problem);
  if (problem) return;
  renderChart(from, to, await fetchLogs(from, to));
}

// ---------------------------------------------------------------------------
// Per-day list

const ICON_BUTTON =
  'flex h-8 w-8 items-center justify-center rounded-full border border-neutral-200 text-neutral-500 transition hover:border-orange-500 hover:text-orange-500 dark:border-neutral-700 dark:text-neutral-400';
const ICON_BUTTON_DANGER =
  'flex h-8 w-8 items-center justify-center rounded-full border border-neutral-200 text-neutral-500 transition hover:border-red-500 hover:text-red-500 dark:border-neutral-700 dark:text-neutral-400';
const ICON_EDIT = '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const ICON_TRASH = '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';

function formatGap(ms) {
  const minutes = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h >= 24) {
    const d = Math.floor(h / 24);
    return `${d} hari${h % 24 ? ` ${h % 24}j` : ''}`;
  }
  if (!h) return `${m}m`;
  return m ? `${h}j ${m}m` : `${h}j`;
}

// "⏱ 3j 15m · ▲ +10 ml" against the session just before this one.
function diffLine(log, prev) {
  if (!prev) return '';
  const gap = formatGap(new Date(log.pumped_at) - new Date(prev.pumped_at));
  const prevDay = isoOf(new Date(prev.pumped_at));
  const logDay = isoOf(new Date(log.pumped_at));
  const otherDay =
    prevDay === logDay ? '' : prevDay === shiftISO(logDay, -1) ? ' (dari kemarin)' : ` (dari ${new Date(prev.pumped_at).getDate()}/${new Date(prev.pumped_at).getMonth() + 1})`;
  const delta = total(log) - total(prev);
  const deltaHtml =
    delta > 0
      ? `<span class="text-emerald-600 dark:text-emerald-400">▲ +${ml(delta)}</span>`
      : delta < 0
        ? `<span class="text-red-600 dark:text-red-400">▼ −${ml(-delta)}</span>`
        : '<span>= sama</span>';
  return `<p class="mt-0.5 text-xs tabular-nums text-neutral-500">⏱ ${gap}${otherDay} · ${deltaHtml}</p>`;
}

function renderList() {
  const list = $('log-list');
  if (!listLogs.length) {
    list.innerHTML = '<p class="text-sm text-neutral-500">Belum ada catatan di tanggal ini.</p>';
    return;
  }
  // Newest first.
  // Each row compares with the session right before it (chronologically).
  const prevOf = new Map(listLogs.map((log, i) => [log.id, i ? listLogs[i - 1] : listPrev]));
  list.innerHTML = [...listLogs]
    .reverse()
    .map((log) => {
      const time = hhmmOf(new Date(log.pumped_at)).replace(':', '.');
      const stockMl = stockOf(log);
      const stock = stockMl
        ? `<span class="ml-1 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">stok ${ml(stockMl)}</span>`
        : '';
      return `
        <div class="flex items-center gap-3 rounded-lg border border-neutral-200 py-2.5 pl-4 pr-2.5 dark:border-neutral-800">
          <div class="min-w-0 flex-1 text-sm">
            <p class="truncate">
              <span class="tabular-nums font-medium text-neutral-900 dark:text-white">${time}</span>
              <span class="tabular-nums text-neutral-700 dark:text-neutral-300">· ${ml(total(log))}</span>
              <span class="tabular-nums text-xs text-neutral-500">(${num(log.left_ml)}/${num(log.right_ml)})</span>
            </p>
            <p class="text-xs leading-relaxed text-neutral-500">${escapeHtml(conditionLabel(log))}${stock}</p>
            ${diffLine(log, prevOf.get(log.id))}
          </div>
          <div class="flex flex-none items-center gap-1.5">
            <button type="button" data-edit="${log.id}" aria-label="Edit sesi" title="Edit" class="${ICON_BUTTON}">${ICON_EDIT}</button>
            <button type="button" data-delete="${log.id}" aria-label="Hapus sesi" title="Hapus" class="${ICON_BUTTON_DANGER}">${ICON_TRASH}</button>
          </div>
        </div>`;
    })
    .join('');
}

async function loadList() {
  const day = $('list-day').value || todayISO();
  const [logs, prev] = await Promise.all([fetchLogs(day, day), fetchPrevious(day)]);
  listLogs = logs;
  listPrev = prev;
  renderList();
}

async function handleListClick(event) {
  const button = event.target.closest('button');
  if (!button) return;
  const log = listLogs.find((l) => l.id === (button.dataset.edit || button.dataset.delete));
  if (!log) return;
  if (button.dataset.edit) return openEdit(log);

  const sure = await confirmDialog(
    `Sesi jam ${hhmmOf(new Date(log.pumped_at))} (${ml(total(log))}) akan dihapus.`,
    { title: 'Hapus sesi pumping?', confirmText: 'Hapus', danger: true }
  );
  if (!sure) return;
  const { error } = await db.from('pumping_logs').delete().eq('id', log.id);
  if (error) {
    await alertDialog(error.message, { title: 'Gagal menghapus', error: true });
    return;
  }
  if (editing && editing.id === log.id) resetForm();
  await refreshAll();
}

// ---------------------------------------------------------------------------

async function refreshAll() {
  try {
    await Promise.all([loadToday(), loadRange(), loadList()]);
  } catch (error) {
    fail(error);
  }
}

requireAuth().then(async (s) => {
  if (!s) return;
  session = s;
  const { children, active } = await loadChildContext();
  renderNav('pumping', s.user.email, { children, activeChild: active });

  if (!active || active.status !== 'born') {
    $('no-child').classList.remove('hidden');
    return;
  }
  child = active;
  $('page-title').textContent = `Pumping ${childLabel(child)}`;

  try {
    await loadTarget();
  } catch (error) {
    fail(error);
    return;
  }
  $('content').classList.remove('hidden');

  styleInputs();
  initDatePickers(document);
  const minISO = shiftISO(todayISO(), -BACK_DAYS);
  form.elements.pump_date.min = minISO;
  form.elements.pump_date._flatpickr?.set('minDate', minISO);

  const today = todayISO();
  setDateValue($('range-from'), shiftISO(today, -6));
  setDateValue($('range-to'), today);
  setDateValue($('list-day'), today);

  form.addEventListener('change', (event) => {
    if (event.target.name === 'when' && event.target.value === 'other') fillNowIfEmpty();
    if (/^(when|(left|right)_(timing|satisfied))$/.test(event.target.name)) applyVisibility();
  });
  form.addEventListener('submit', handleSubmit);
  $('pump-cancel').addEventListener('click', () => {
    resetForm();
    showStatus('');
  });
  $('target-toggle').addEventListener('click', () => openTargetForm(targetForm.classList.contains('hidden')));
  $('target-cancel').addEventListener('click', () => openTargetForm(false));
  $('target-clear').addEventListener('click', () => saveTarget(null));
  targetForm.addEventListener('submit', handleTargetSubmit);
  $('range-from').addEventListener('change', () => loadRange().catch(fail));
  $('range-to').addEventListener('change', () => loadRange().catch(fail));
  $('list-day').addEventListener('change', () => loadList().catch(fail));
  $('log-list').addEventListener('click', handleListClick);

  applyVisibility();
  await refreshAll();
});
