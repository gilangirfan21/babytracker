import { db, requireAuth } from './db.js';
import { renderNav } from './nav.js';
import { loadChildContext, childLabel } from './children.js';
import { todayISO } from './child-growth.js';
import { escapeHtml, styleInputs, statusSetter, toneText, formatGap, ACTION_BUTTON, ACTION_BUTTON_DANGER, INPUT_CLASS } from './ui.js';
import {
  KIND_LABEL,
  KIND_ICON,
  hhmm,
  formatMl,
  timeOf,
  nowHHMM,
  toISO,
  slotStatus,
  dayTotals,
  buildTimeline,
  lastFedAt,
  generateSlots,
  sortSlots,
  validateSlots,
  PRESETS,
} from './feeding.js';
import { pushStatus, enablePush, disablePush, refreshPushOwner, testNotification } from './push.js';
import { confirmDialog, alertDialog } from './dialog.js';

const $ = (id) => document.getElementById(id);

const summaryEl = $('summary');
const timelineEl = $('timeline');
const logPanel = $('log-panel');
const logForm = $('log-form');
const planSection = $('plan-section');
const planRows = $('plan-rows');
const showLogStatus = statusSetter($('log-status'));
const showPlanStatus = statusSetter($('plan-status'));

// Schedule rows: no top margin, tighter sides so four columns fit a phone.
const ROW_INPUT = INPUT_CLASS.replace('mt-2 ', '').replace('px-4', 'px-3');
const BUTTON_PRIMARY_SM =
  'rounded-full bg-orange-500 px-4 py-1 text-xs font-medium text-neutral-950 transition hover:bg-orange-400';

let session = null;
let child = null;
let plan = null;
let day = todayISO();
let slots = [];
let logs = [];
// What the log form is for: { mode: 'slot' | 'topup' | 'extra', slot }
let logContext = null;

// ---------------------------------------------------------------------------
// Day

const isToday = () => day === todayISO();

function shiftDay(iso, delta) {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + delta);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function dayLabel(iso) {
  const text = new Date(`${iso}T00:00:00`).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return isToday() ? `Hari ini · ${text}` : text;
}

function setDay(next) {
  day = next > todayISO() ? todayISO() : next;
  const url = new URL(window.location.href);
  if (isToday()) url.searchParams.delete('day');
  else url.searchParams.set('day', day);
  history.replaceState(null, '', url);
  closeLog();
  loadDay();
}

function missingTablesMessage(error) {
  const text = error?.message || String(error);
  if (/feeding_|schema cache|does not exist/i.test(text)) {
    return 'Tabel jadwal minum belum ada. Jalankan supabase/sharing.sql lalu supabase/feeding.sql di Supabase SQL Editor.';
  }
  return `Gagal memuat: ${text}`;
}

async function loadDay() {
  $('day-label').textContent = dayLabel(day);
  $('today-btn').classList.toggle('hidden', isToday());
  $('next-day').disabled = isToday();

  if (plan && isToday()) {
    const { error } = await db.rpc('feeding_sync_today', { p_child: child.id });
    if (error) console.warn('feeding_sync_today', error.message);
  }

  const [slotRes, logRes] = await Promise.all([
    db.from('feeding_slots').select('*').eq('child_id', child.id).eq('day', day).order('slot_time'),
    db.from('feeding_logs').select('*').eq('child_id', child.id).eq('day', day).order('fed_at'),
  ]);
  const error = slotRes.error || logRes.error;
  if (error) {
    summaryEl.innerHTML = `<p class="rounded-xl border border-orange-500/40 px-5 py-4 text-sm text-orange-500">${escapeHtml(missingTablesMessage(error))}</p>`;
    timelineEl.innerHTML = '';
    return;
  }
  slots = slotRes.data || [];
  logs = logRes.data || [];
  renderSummary();
  renderTimeline();
}

// ---------------------------------------------------------------------------
// Rendering

function progressBar(value, target) {
  const pct = target > 0 ? Math.min(100, Math.round((value / target) * 100)) : 0;
  return `
    <div class="mt-2 h-2 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
      <div class="h-full rounded-full ${pct >= 100 ? 'bg-emerald-500' : 'bg-orange-500'}" style="width:${pct}%"></div>
    </div>`;
}

function renderSummary() {
  const t = dayTotals(slots, logs);
  const hasBottle = t.targetMl > 0 || t.bottleCount > 0;
  const hasDbf = t.dbfPlanned > 0 || t.dbfCount > 0;

  if (!hasBottle && !hasDbf) {
    summaryEl.innerHTML = plan
      ? `<p class="rounded-xl border border-dashed border-neutral-300 px-5 py-6 text-center text-sm text-neutral-500 dark:border-neutral-800">
          Belum ada jadwal atau catatan untuk hari ini.</p>`
      : `<p class="rounded-xl border border-dashed border-neutral-300 px-5 py-6 text-center text-sm text-neutral-500 dark:border-neutral-800">
          Belum ada jadwal. Atur dulu di bagian <strong>⚙️ Atur jadwal</strong> di bawah.</p>`;
    return;
  }

  const bottle = hasBottle
    ? `
      <div class="min-w-0 flex-1 rounded-xl border border-neutral-200 p-4 sm:p-5 dark:border-neutral-800">
        <p class="truncate text-xs uppercase tracking-wider sm:tracking-widest text-neutral-500">🍼 Botol · ${t.bottleCount}×</p>
        <p class="mt-1 text-xl sm:text-2xl font-semibold tabular-nums text-neutral-900 dark:text-white">
          ${formatMl(t.consumedMl)}${t.targetMl ? ` <span class="whitespace-nowrap text-sm font-normal sm:text-base text-neutral-500">/ ${formatMl(t.targetMl)}</span>` : ''}
        </p>
        ${t.targetMl ? progressBar(t.consumedMl, t.targetMl) : ''}
        ${
          t.targetMl
            ? `<p class="mt-2 text-sm ${t.shortMl ? toneText('warn') : toneText('ok')}">
                ${t.shortMl ? `Kurang ${formatMl(t.shortMl)}` : 'Target tercapai ✓'}</p>`
            : ''
        }
      </div>`
    : '';

  const dbf = hasDbf
    ? `
      <div class="min-w-0 flex-1 rounded-xl border border-neutral-200 p-4 sm:p-5 dark:border-neutral-800">
        <p class="truncate text-xs uppercase tracking-wider sm:tracking-widest text-neutral-500">🤱 DBF</p>
        <p class="mt-1 text-xl sm:text-2xl font-semibold tabular-nums text-neutral-900 dark:text-white">
          ${t.dbfCount}×${t.dbfPlanned ? ` <span class="whitespace-nowrap text-sm font-normal sm:text-base text-neutral-500">/ ${t.dbfPlanned}×</span>` : ''}
        </p>
        ${t.dbfPlanned ? progressBar(t.dbfCount, t.dbfPlanned) : ''}
        ${
          t.dbfPlanned
            ? `<p class="mt-2 text-sm ${t.dbfCount < t.dbfPlanned ? 'text-neutral-500' : toneText('ok')}">
                ${t.dbfCount < t.dbfPlanned ? `${t.dbfPlanned - t.dbfCount}× lagi` : 'Sesuai jadwal ✓'}</p>`
            : ''
        }
      </div>`
    : '';

  summaryEl.innerHTML = `
    <p class="mb-3 text-sm font-medium text-neutral-900 dark:text-white">${isToday() ? 'Ringkasan hari ini' : 'Ringkasan'}</p>
    <div class="flex gap-3">${bottle}${dbf}</div>`;
}

// Compact icon buttons so a log stays on one line on a phone.
const ICON_BUTTON =
  'flex h-8 w-8 flex-none items-center justify-center rounded-full border border-neutral-200 text-neutral-500 transition hover:border-orange-500 hover:text-orange-500 dark:border-neutral-700 dark:text-neutral-400';
const ICON_BUTTON_DANGER =
  'flex h-8 w-8 flex-none items-center justify-center rounded-full border border-neutral-200 text-neutral-500 transition hover:border-red-500 hover:text-red-500 dark:border-neutral-700 dark:text-neutral-400';
const ICON_EDIT = '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const ICON_TRASH = '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';

const logButtons = (log) => `
  <button type="button" data-edit-log="${log.id}" aria-label="Edit catatan" title="Edit" class="${ICON_BUTTON}">${ICON_EDIT}</button>
  <button type="button" data-delete-log="${log.id}" aria-label="Hapus catatan" title="Hapus" class="${ICON_BUTTON_DANGER}">${ICON_TRASH}</button>`;

const pill = (cls, text) => `<span class="ml-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs ${cls}">${text}</span>`;
const PILL_OK = 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400';
const PILL_WARN = 'bg-orange-500/10 text-orange-600 dark:text-orange-400';
const PILL_MUTED = 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400';

// Timeline dot on the vertical line, by state.
const DOT_BASE = 'absolute -left-[32px] top-3.5 flex h-[15px] w-[15px] items-center justify-center rounded-full text-[9px] font-bold text-white';
const DOTS = {
  done: `${DOT_BASE} bg-emerald-500">✓`,
  short: `${DOT_BASE} bg-orange-500">!`,
  missed: `${DOT_BASE} border-2 border-orange-500 bg-white dark:bg-neutral-950">`,
  upcoming: `${DOT_BASE} border-2 border-neutral-300 bg-white dark:border-neutral-700 dark:bg-neutral-950">`,
  extra: `${DOT_BASE} border-2 border-dashed border-neutral-400 bg-white dark:bg-neutral-950">`,
};
const dot = (state) => `<span aria-hidden="true" class="${DOTS[state]}</span>`;

// "(telat 15m)" / "(lebih awal 10m)" / "(tepat waktu)": actual vs scheduled.
function offsetText(actual, scheduled) {
  const diff = actual - scheduled;
  if (Math.abs(diff) < 60000) return `<span class="${toneText('ok')}">(tepat waktu)</span>`;
  return diff > 0
    ? `<span class="${toneText('warn')}">(telat ${formatGap(diff)})</span>`
    : `<span class="text-sky-600 dark:text-sky-400">(lebih awal ${formatGap(-diff)})</span>`;
}

function gapRow(text) {
  return `<li class="py-1.5 text-xs text-neutral-500">⏱ ${text}</li>`;
}

function slotEntryHtml(entry, now) {
  const { slot, logs: mine, status } = entry;
  const bottle = slot.kind === 'bottle';
  const scheduled = new Date(slot.scheduled_at);
  const target = bottle && slot.target_ml ? formatMl(slot.target_ml) : '';
  const notes = mine.map((l) => l.notes).filter(Boolean).map(escapeHtml).join(' · ');

  let what = `${KIND_ICON[slot.kind]} ${KIND_LABEL[slot.kind]}`;
  let badge = '';
  let detail = `Jadwal <span class="tabular-nums">${hhmm(slot.slot_time)}</span>${target ? ` · target ${target}` : ''}`;
  let actions = '';
  let box = 'border-neutral-200 dark:border-neutral-800';

  if (!mine.length) {
    if (target) what += ` <span class="font-medium">${target}</span>`;
    detail = `Jadwal <span class="tabular-nums">${hhmm(slot.slot_time)}</span>`;
    if (status.state === 'missed') {
      badge = pill(PILL_WARN, 'Belum dicatat');
      if (isToday()) detail += ` · lewat ${formatGap(now - scheduled)}`;
    } else {
      badge = '<span class="ml-1 text-xs text-neutral-500">Nanti</span>';
      detail += ` · ${formatGap(scheduled - now)} lagi`;
      box += ' opacity-70';
    }
    actions = `<button type="button" data-log-slot="${slot.id}" class="${BUTTON_PRIMARY_SM}">Catat</button>`;
  } else {
    if (bottle) what += ` <span class="font-medium">${formatMl(status.got)}</span>`;
    detail += ` · aktual <span class="tabular-nums">${timeOf(mine[0].fed_at)}</span> ${offsetText(entry.at, scheduled)}`;
    if (status.state === 'short') {
      badge = pill(PILL_WARN, `kurang ${formatMl(status.short)}`);
      box = 'border-orange-500/40';
      actions = `<button type="button" data-topup-slot="${slot.id}" class="${ACTION_BUTTON}">+ Tambah</button>`;
    } else {
      badge = pill(PILL_OK, bottle && slot.target_ml ? 'Pas target' : 'Sudah');
    }
    if (mine.length === 1) actions += logButtons(mine[0]);
  }

  // Several logs on one slot (first + top-ups): one line each, so every one
  // can be fixed or removed.
  const subLogs =
    mine.length > 1
      ? `<div class="mt-2 space-y-1.5 border-t border-neutral-200 pt-2 dark:border-neutral-800">
          ${mine
            .map(
              (l, i) => `
            <div class="flex items-center gap-2">
              <p class="min-w-0 flex-1 truncate text-xs text-neutral-600 dark:text-neutral-400">
                <span class="tabular-nums font-medium text-neutral-800 dark:text-neutral-200">${timeOf(l.fed_at)}</span>
                · ${i === 0 ? 'pertama' : 'susulan'}${l.kind === 'bottle' ? ` · ${formatMl(l.amount_ml)}` : ''}</p>
              ${logButtons(l)}
            </div>`
            )
            .join('')}
        </div>`
      : '';

  const time = mine.length ? timeOf(mine[0].fed_at) : hhmm(slot.slot_time);
  return `
    <li class="relative">
      ${dot(status.state)}
      <div class="rounded-lg border px-4 py-3 ${box}">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="min-w-0 text-sm">
            <p><span class="font-medium tabular-nums text-neutral-900 dark:text-white">${time}</span>
              <span class="text-neutral-700 dark:text-neutral-300">· ${what}</span>${badge}</p>
            <p class="mt-1 text-xs text-neutral-500">${detail}${notes ? ` · ${notes}` : ''}</p>
          </div>
          <div class="flex flex-none items-center gap-1.5">${actions}</div>
        </div>
        ${subLogs}
      </div>
    </li>`;
}

function extraEntryHtml(entry) {
  const log = entry.logs[0];
  const amount = log.kind === 'bottle' ? ` <span class="font-medium">${formatMl(log.amount_ml)}</span>` : '';
  return `
    <li class="relative">
      ${dot('extra')}
      <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-neutral-300 bg-neutral-50 px-4 py-3 dark:border-neutral-700 dark:bg-neutral-900/40">
        <div class="min-w-0 text-sm">
          <p><span class="font-medium tabular-nums text-neutral-900 dark:text-white">${timeOf(log.fed_at)}</span>
            <span class="text-neutral-700 dark:text-neutral-300">· ${KIND_ICON[log.kind]} ${KIND_LABEL[log.kind]}${amount}</span>${pill(PILL_MUTED, 'Di luar jadwal')}</p>
          <p class="mt-1 text-xs text-neutral-500">Tanpa jadwal${log.notes ? ` · ${escapeHtml(log.notes)}` : ''}</p>
        </div>
        <div class="flex flex-none items-center gap-1.5">${logButtons(log)}</div>
      </div>
    </li>`;
}

function renderTimeline() {
  const now = new Date();
  const entries = buildTimeline(slots, logs, now);
  const logged = entries.filter((e) => e.type === 'slot' && e.logs.length).length;
  const extras = entries.filter((e) => e.type === 'extra').length;

  const counts = [];
  if (slots.length) counts.push(`${logged}/${slots.length} tercatat`);
  if (extras) counts.push(`${extras} di luar jadwal`);
  $('timeline-count').textContent = counts.length ? counts.join(' · ') : 'kosong';

  if (!entries.length) {
    timelineEl.innerHTML = `<li class="py-6 text-center text-sm text-neutral-500">Belum ada jadwal atau catatan untuk hari ini.</li>`;
    timelineEl.className = 'mt-4';
    return;
  }

  // Right after the last logged entry (today only): time since the last feed.
  const lastLoggedIndex = entries.map((e) => !!e.lastAt).lastIndexOf(true);
  const lastFed = lastFedAt(logs);

  timelineEl.className = 'ml-2 mt-4 space-y-1 border-l border-neutral-200 pl-6 dark:border-neutral-800';
  timelineEl.innerHTML = entries
    .map((entry, i) => {
      const gap = entry.gapMs != null ? gapRow(`selang <span class="font-medium tabular-nums text-neutral-700 dark:text-neutral-300">${formatGap(entry.gapMs)}</span>`) : '';
      const row = entry.type === 'slot' ? slotEntryHtml(entry, now) : extraEntryHtml(entry);
      const since =
        i === lastLoggedIndex && isToday() && lastFed && now > lastFed
          ? gapRow(`<span class="font-medium tabular-nums text-neutral-700 dark:text-neutral-300">${formatGap(now - lastFed)}</span> sejak minum terakhir`)
          : '';
      return gap + row + since;
    })
    .join('');
}

// ---------------------------------------------------------------------------
// Log form

const logField = (name) => logForm.elements[name];
const selectedKind = () => logForm.querySelector('input[name="kind"]:checked').value;

function applyKindVisibility() {
  $('amount-field').classList.toggle('hidden', selectedKind() !== 'bottle');
}

// mode: 'slot' | 'topup' | 'extra' | 'edit' (with `log`)
function openLog(mode, slot = null, log = null) {
  logContext = { mode, slot, log };
  logForm.reset();
  showLogStatus('');
  logForm.querySelector('button[type="submit"]').textContent = mode === 'edit' ? 'Simpan perubahan' : 'Simpan';

  const kind = log ? log.kind : slot ? (mode === 'topup' ? 'bottle' : slot.kind) : 'bottle';
  logForm.querySelector(`input[name="kind"][value="${kind}"]`).checked = true;
  // A scheduled entry keeps its slot's kind; only extra entries can switch.
  $('kind-field').classList.toggle('hidden', !(mode === 'extra' || (mode === 'edit' && !slot)));

  const status = slot ? slotStatus(slot, logs) : null;
  if (mode === 'edit') {
    $('log-title').textContent = slot
      ? `Edit catatan sesi jam ${hhmm(slot.slot_time)} · ${KIND_LABEL[log.kind]}`
      : `Edit catatan jam ${timeOf(log.fed_at)}`;
    logField('amount_ml').value = log.amount_ml != null ? Math.round(log.amount_ml) : '';
    logField('notes').value = log.notes || '';
    $('amount-hint').textContent =
      slot && slot.target_ml ? `Target sesi ${formatMl(slot.target_ml)}. Total tercatat sekarang ${formatMl(status.got)}.` : '';
    logField('fed_time').value = timeOf(log.fed_at);
    applyKindVisibility();
    logPanel.classList.remove('hidden');
    logPanel.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (selectedKind() === 'bottle') logField('amount_ml').focus();
    return;
  }
  if (mode === 'slot') {
    $('log-title').textContent = `Catat sesi jam ${hhmm(slot.slot_time)} · ${KIND_LABEL[slot.kind]}`;
    logField('amount_ml').value = slot.target_ml ? Math.round(slot.target_ml) : '';
    $('amount-hint').textContent = slot.target_ml ? `Target ${formatMl(slot.target_ml)}. Ubah kalau kurang/lebih.` : '';
  } else if (mode === 'topup') {
    $('log-title').textContent = `Tambah susulan untuk jam ${hhmm(slot.slot_time)}`;
    logField('amount_ml').value = Math.round(status.short);
    $('amount-hint').textContent = `Sudah ${formatMl(status.got)} dari target ${formatMl(slot.target_ml)}.`;
  } else {
    $('log-title').textContent = 'Catat di luar jadwal / susulan';
    $('amount-hint').textContent = '';
  }

  logField('fed_time').value = isToday() ? nowHHMM() : slot ? hhmm(slot.slot_time) : '12:00';
  applyKindVisibility();
  logPanel.classList.remove('hidden');
  logPanel.scrollIntoView({ behavior: 'smooth', block: 'center' });
  if (selectedKind() === 'bottle') logField('amount_ml').focus();
}

function closeLog() {
  logContext = null;
  logPanel.classList.add('hidden');
}

async function handleLogSubmit(event) {
  event.preventDefault();
  if (!logContext) return;
  const kind = selectedKind();
  const time = logField('fed_time').value;
  const amount = Number(logField('amount_ml').value);

  if (!time) return showLogStatus('Isi jam minum.', 'error');
  if (kind === 'bottle' && !(amount > 0 && amount < 1000)) return showLogStatus('Isi jumlah cc (1–999).', 'error');

  const button = logForm.querySelector('button[type="submit"]');
  button.disabled = true;
  showLogStatus('Menyimpan...');
  const fields = {
    fed_at: toISO(day, time),
    kind,
    amount_ml: kind === 'bottle' ? amount : null,
    notes: logField('notes').value.trim() || null,
  };
  const { error } =
    logContext.mode === 'edit'
      ? await db.from('feeding_logs').update(fields).eq('id', logContext.log.id)
      : await db.from('feeding_logs').insert({
          ...fields,
          child_id: child.id,
          user_id: session.user.id,
          slot_id: logContext.slot?.id || null,
          day,
        });
  button.disabled = false;
  if (error) return showLogStatus(`Gagal menyimpan: ${error.message}`, 'error');

  closeLog();
  await loadDay();
}

async function handleListClick(event) {
  const target = event.target.closest('button');
  if (!target) return;
  const { logSlot, topupSlot, editLog, deleteLog } = target.dataset;
  if (logSlot) openLog('slot', slots.find((s) => s.id === logSlot));
  if (topupSlot) openLog('topup', slots.find((s) => s.id === topupSlot));
  if (editLog) {
    const log = logs.find((l) => l.id === editLog);
    if (log) openLog('edit', slots.find((s) => s.id === log.slot_id) || null, log);
  }
  if (deleteLog) {
    if (!(await confirmDialog('Catatan minum ini akan dihapus.', { title: 'Hapus catatan?', confirmText: 'Hapus', danger: true }))) return;
    const { error } = await db.from('feeding_logs').delete().eq('id', deleteLog);
    if (error) return alertDialog(error.message, { title: 'Gagal menghapus', error: true });
    await loadDay();
  }
}

// ---------------------------------------------------------------------------
// Plan editor

function rowHtml(row) {
  const bottle = row.kind === 'bottle';
  return `
    <div data-row class="grid grid-cols-[4.5rem_minmax(0,1fr)_3.75rem_1.5rem] items-center gap-1.5 sm:grid-cols-[7rem_minmax(0,1fr)_6rem_2rem] sm:gap-2">
      <input type="time" data-f="time" value="${row.time || ''}" aria-label="Jam" class="${ROW_INPUT}" />
      <select data-f="kind" aria-label="Jenis" class="${ROW_INPUT}">
        <option value="bottle" ${bottle ? 'selected' : ''}>Botol</option>
        <option value="dbf" ${bottle ? '' : 'selected'}>DBF</option>
      </select>
      <input type="number" data-f="ml" min="1" max="999" step="5" inputmode="numeric" placeholder="cc" aria-label="Target cc"
        value="${bottle && row.target_ml ? Math.round(row.target_ml) : ''}" ${bottle ? '' : 'disabled'} class="${ROW_INPUT} disabled:opacity-40" />
      <button type="button" data-remove-row aria-label="Hapus sesi" class="justify-self-center text-neutral-400 transition hover:text-red-500">✕</button>
    </div>`;
}

function renderRows(rows) {
  planRows.innerHTML = rows.length
    ? rows.map(rowHtml).join('')
    : '<p class="text-sm text-neutral-500">Belum ada sesi. Pakai “Mulai cepat” atau “+ Tambah sesi”.</p>';
  updatePlanTotal();
}

function readRows() {
  return [...planRows.querySelectorAll('[data-row]')].map((el) => {
    const kind = el.querySelector('[data-f="kind"]').value;
    const ml = el.querySelector('[data-f="ml"]').value;
    return { time: el.querySelector('[data-f="time"]').value, kind, target_ml: kind === 'bottle' && ml !== '' ? Number(ml) : null };
  });
}

function updatePlanTotal() {
  const rows = readRows();
  const bottles = rows.filter((r) => r.kind === 'bottle');
  const ml = bottles.reduce((t, r) => t + (Number(r.target_ml) || 0), 0);
  $('plan-count').textContent = rows.length ? `· ${rows.length}×` : '';
  $('plan-total').textContent = rows.length
    ? `Botol ${bottles.length}× = ${formatMl(ml)}/hari · DBF ${rows.length - bottles.length}×`
    : '';
}

function fillPlanForm() {
  const p = plan || {};
  renderRows(plan ? sortSlots(plan.slots || []) : generateSlots(PRESETS[0].config));
  $('rem-enabled').checked = p.reminders_enabled ?? true;
  $('rem-before').value = String(p.remind_before_min ?? 0);
  $('rem-repeat').value = String(p.repeat_every_min ?? 0);
  $('rem-max').value = String(p.max_repeats || 3);
  $('sum-enabled').checked = p.summary_enabled ?? true;
  $('sum-time').value = p.summary_time ? hhmm(p.summary_time) : '21:00';
  syncReminderInputs();
}

function syncReminderInputs() {
  const on = $('rem-enabled').checked;
  ['rem-before', 'rem-repeat', 'rem-max'].forEach((id) => ($(id).disabled = !on));
  $('rem-max').disabled = !on || $('rem-repeat').value === '0';
  $('sum-time').disabled = !$('sum-enabled').checked;
}

async function savePlan() {
  const rows = sortSlots(readRows());
  const problem = validateSlots(rows);
  if (problem) return showPlanStatus(problem, 'error');

  const repeat = Number($('rem-repeat').value);
  const payload = {
    child_id: child.id,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Jakarta',
    slots: rows.map((r) => ({ time: r.time, kind: r.kind, target_ml: r.kind === 'bottle' ? Number(r.target_ml) : null })),
    reminders_enabled: $('rem-enabled').checked,
    remind_before_min: Number($('rem-before').value),
    repeat_every_min: repeat,
    max_repeats: repeat ? Number($('rem-max').value) : 0,
    summary_enabled: $('sum-enabled').checked,
    summary_time: $('sum-time').value || '21:00',
    updated_at: new Date().toISOString(),
    updated_by: session.user.id,
  };

  const button = $('plan-save');
  button.disabled = true;
  showPlanStatus('Menyimpan...');
  const { data, error } = await db.from('feeding_plans').upsert(payload, { onConflict: 'child_id' }).select().single();
  if (error) {
    button.disabled = false;
    return showPlanStatus(`Gagal menyimpan: ${missingTablesMessage(error)}`, 'error');
  }
  plan = data;
  const { error: syncError } = await db.rpc('feeding_sync_today', { p_child: child.id });
  button.disabled = false;
  if (syncError) return showPlanStatus(`Jadwal tersimpan, tapi gagal membuat jadwal hari ini: ${syncError.message}`, 'error');

  renderRows(sortSlots(plan.slots));
  showPlanStatus('Jadwal tersimpan dan jadwal hari ini ikut diperbarui. Sesi yang sudah dicatat tetap disimpan.', 'success');
  if (!isToday()) setDay(todayISO());
  else await loadDay();
}

function wirePlanEditor() {
  $('presets').innerHTML = PRESETS.map(
    (p) => `<button type="button" data-preset="${p.key}" class="${ACTION_BUTTON}">${p.label}</button>`
  ).join('');
  $('presets').addEventListener('click', (e) => {
    const preset = PRESETS.find((p) => p.key === e.target.closest('[data-preset]')?.dataset.preset);
    if (preset) renderRows(generateSlots(preset.config));
  });

  $('gen-btn').addEventListener('click', () => {
    const count = Number($('gen-count').value);
    if (!(count >= 1 && count <= 24)) return showPlanStatus('Jumlah sesi 1–24.', 'error');
    const every = Number($('gen-every').value) || null;
    renderRows(
      generateSlots({
        count,
        start: $('gen-start').value || '06:00',
        everyHours: every,
        pattern: $('gen-pattern').value,
        targetMl: Number($('gen-ml').value) || 120,
      })
    );
    showPlanStatus('Jadwal dibuat. Cek lalu klik Simpan jadwal.');
  });

  $('add-row').addEventListener('click', () => {
    const rows = readRows();
    const last = rows[rows.length - 1];
    rows.push({ time: '', kind: last?.kind || 'bottle', target_ml: last?.target_ml || 120 });
    renderRows(rows);
    planRows.querySelector('[data-row]:last-child [data-f="time"]')?.focus();
  });

  planRows.addEventListener('click', (e) => {
    if (!e.target.closest('[data-remove-row]')) return;
    e.target.closest('[data-row]').remove();
    if (!planRows.querySelector('[data-row]')) renderRows([]);
    updatePlanTotal();
  });
  planRows.addEventListener('change', (e) => {
    if (e.target.dataset.f === 'kind') {
      const ml = e.target.closest('[data-row]').querySelector('[data-f="ml"]');
      ml.disabled = e.target.value !== 'bottle';
      if (ml.disabled) ml.value = '';
      else if (!ml.value) ml.value = 120;
    }
    updatePlanTotal();
  });
  planRows.addEventListener('input', updatePlanTotal);

  ['rem-enabled', 'rem-repeat', 'sum-enabled'].forEach((id) => $(id).addEventListener('change', syncReminderInputs));
  $('plan-save').addEventListener('click', savePlan);
}

// ---------------------------------------------------------------------------
// Push on this device

async function renderPush() {
  const status = await pushStatus();
  $('push-message').textContent = status.message;
  const toggle = $('push-toggle');
  const canToggle = status.state === 'on' || status.state === 'off';
  toggle.classList.toggle('hidden', !canToggle);
  toggle.textContent = status.state === 'on' ? 'Matikan di perangkat ini' : 'Aktifkan notifikasi';
  toggle.dataset.state = status.state;
  $('push-test').classList.toggle('hidden', status.state !== 'on');
}

function wirePush() {
  $('push-toggle').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    button.disabled = true;
    try {
      if (button.dataset.state === 'on') await disablePush();
      else await enablePush();
    } catch (error) {
      $('push-message').textContent = error.message;
      button.disabled = false;
      return;
    }
    button.disabled = false;
    await renderPush();
  });
  $('push-test').addEventListener('click', () =>
    testNotification().catch((error) => ($('push-message').textContent = error.message))
  );
}

// ---------------------------------------------------------------------------

requireAuth().then(async (s) => {
  if (!s) return;
  session = s;
  const { children, active } = await loadChildContext();
  renderNav('menyusu', s.user.email, { children, activeChild: active });

  if (!active || active.status !== 'born') {
    $('no-child').classList.remove('hidden');
    return;
  }
  child = active;
  $('page-title').textContent = `Minum ${childLabel(child)}`;
  $('content').classList.remove('hidden');
  styleInputs();

  const wanted = new URLSearchParams(window.location.search).get('day');
  if (wanted && /^\d{4}-\d{2}-\d{2}$/.test(wanted) && wanted <= todayISO()) day = wanted;

  const { data, error } = await db.from('feeding_plans').select('*').eq('child_id', child.id).maybeSingle();
  if (error) {
    summaryEl.innerHTML = `<p class="rounded-xl border border-orange-500/40 px-5 py-4 text-sm text-orange-500">${escapeHtml(missingTablesMessage(error))}</p>`;
    return;
  }
  plan = data;
  if (!plan) planSection.open = true;

  wirePlanEditor();
  fillPlanForm();
  wirePush();

  $('prev-day').addEventListener('click', () => setDay(shiftDay(day, -1)));
  $('next-day').addEventListener('click', () => setDay(shiftDay(day, 1)));
  $('today-btn').addEventListener('click', () => setDay(todayISO()));
  $('extra-btn').addEventListener('click', () => openLog('extra'));
  $('log-cancel').addEventListener('click', closeLog);
  logForm.addEventListener('submit', handleLogSubmit);
  logForm.addEventListener('change', (e) => e.target.name === 'kind' && applyKindVisibility());
  timelineEl.addEventListener('click', handleListClick);

  await loadDay();
  refreshPushOwner();
  renderPush();
  openSlotFromUrl();

  // "✓ Habis" tapped on a notification while this page is open (public/push-sw.js).
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'feeding-logged') loadDay();
    });
  }
  // Coming back to the app after logging from a notification.
  document.addEventListener('visibilitychange', () => {
    // Don't refresh under a half-filled form.
    if (document.visibilityState === 'visible' && logPanel.classList.contains('hidden')) loadDay();
  });
});

// "✏️ Isi cc lain" on a notification opens menyusu.html?slot=<id>: go straight
// to that slot's form (or edit its log if it was logged meanwhile).
function openSlotFromUrl() {
  const url = new URL(window.location.href);
  const slotId = url.searchParams.get('slot');
  if (!slotId) return;
  url.searchParams.delete('slot');
  history.replaceState(null, '', url);
  const slot = slots.find((s) => s.id === slotId);
  if (!slot) return;
  const done = logs.filter((l) => l.slot_id === slot.id);
  if (done.length) openLog('edit', slot, done[done.length - 1]);
  else openLog('slot', slot);
}
