import { db, requireAuth } from './db.js';
import { renderNav } from './nav.js';
import { loadChildContext, childLabel, countUsg } from './children.js';
import {
  assessMeasurement,
  formatAge,
  formatDate,
  todayISO,
  daysBetween,
  nextMeasurementDate,
  weightTrend,
  usesCorrectedAge,
} from './child-growth.js';
import { escapeHtml, toneBadge, toneText, formatNumber, ACTION_BUTTON } from './ui.js';
import { dayTotals, nextSlot, formatMl, hhmm, timeOf } from './feeding.js';

const dashboard = document.getElementById('dashboard');
const GESTATION_DAYS = 280; // 40 weeks from HPHT

const BUTTON_PRIMARY =
  'rounded-full bg-orange-500 px-6 py-2.5 text-sm font-medium text-neutral-950 transition hover:bg-orange-400';
const BUTTON_SECONDARY =
  'rounded-full border border-neutral-200 px-6 py-2.5 text-sm font-medium text-neutral-700 transition hover:border-orange-500 hover:text-orange-500 dark:border-neutral-800 dark:text-neutral-300';

function renderEmptyState() {
  dashboard.innerHTML = `
    <div class="flex flex-1 flex-col items-center justify-center gap-6 text-center">
      <p class="text-xs font-medium uppercase tracking-[0.3em] text-neutral-500">Selamat datang</p>
      <h1 class="max-w-md text-3xl font-semibold tracking-tight text-neutral-900 dark:text-white sm:text-4xl">
        Pantau tumbuh kembang si kecil
      </h1>
      <p class="max-w-md text-neutral-600 dark:text-neutral-400">
        Dari masa kandungan sampai umur 5 tahun. Mulai dengan menambahkan data anak.
      </p>
      <a href="profile.html?new=1" class="${BUTTON_PRIMARY}">+ Tambah anak</a>
    </div>`;
}

function renderPregnancy(child) {
  const today = todayISO();
  const totalDays = daysBetween(child.hpht, today);
  const weeks = Math.floor(totalDays / 7);
  const days = totalDays % 7;
  const daysUntilDue = GESTATION_DAYS - totalDays;
  const due = new Date(Date.parse(child.hpht) + GESTATION_DAYS * 86400000).toISOString().slice(0, 10);

  dashboard.innerHTML = `
    <div class="flex flex-1 flex-col items-center justify-center gap-6 text-center">
      <p class="text-xs font-medium uppercase tracking-[0.3em] text-neutral-500">Usia kehamilan · ${escapeHtml(childLabel(child))}</p>
      <h1 class="text-4xl font-semibold tracking-tight text-neutral-900 dark:text-white sm:text-5xl">
        ${weeks} minggu <span class="text-orange-500">${days} hari</span>
      </h1>
      <p class="text-sm text-neutral-500">
        Perkiraan lahir (HPL): <span class="text-neutral-700 dark:text-neutral-300">${formatDate(due)}</span>
        ${daysUntilDue >= 0 ? `&middot; H-${daysUntilDue}` : ''}
      </p>
      <a href="tracker.html" class="${BUTTON_SECONDARY} mt-2">Lihat USG Tracker</a>

      <div class="mt-6 w-full max-w-md rounded-xl border border-orange-500/40 bg-orange-500/5 p-5 text-left">
        <p class="font-medium text-neutral-900 dark:text-white">👶 Si kecil sudah lahir?</p>
        <p class="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
          Pindah ke pemantauan tumbuh kembang 0–5 tahun. Riwayat USG tetap tersimpan.
        </p>
        <a href="profile.html?born=${child.id}" class="${BUTTON_PRIMARY} mt-4 inline-block">Ya, isi data lahir</a>
      </div>
    </div>`;
}

function latestCard(child, latest) {
  if (!latest) {
    return `
      <section class="rounded-xl border border-dashed border-neutral-300 p-6 text-center text-sm text-neutral-500 dark:border-neutral-800">
        Belum ada pengukuran. Catat berat badan pertama si kecil.
      </section>`;
  }

  const assessments = assessMeasurement(child, latest);
  const rows = assessments
    .map(
      (a) => `
      <div class="flex flex-wrap items-center justify-between gap-2 py-2.5">
        <div>
          <p class="text-sm text-neutral-900 dark:text-white">
            ${a.short} <span class="text-neutral-500">&middot; ${formatNumber(a.value)} ${a.unit}</span>
          </p>
          <p class="text-xs text-neutral-500">${a.label}</p>
        </div>
        <div class="flex items-center gap-3">
          <span class="text-xs tabular-nums text-neutral-500">${a.percentile}</span>
          ${toneBadge(a.tone, a.status)}
        </div>
      </div>`
    )
    .join('');

  return `
    <section class="rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
      <h2 class="text-sm font-medium text-neutral-900 dark:text-white">Pengukuran terakhir</h2>
      <p class="text-xs text-neutral-500">
        ${formatDate(latest.measurement_date)} &middot; umur ${formatAge(child.birth_date, latest.measurement_date)}
        ${usesCorrectedAge(child, latest.measurement_date) ? ' &middot; dinilai dengan umur koreksi' : ''}
      </p>
      <div class="mt-2 divide-y divide-neutral-200 dark:divide-neutral-800">
        ${rows || '<p class="py-3 text-sm text-neutral-500">Di luar rentang tabel WHO (0–5 tahun).</p>'}
      </div>
    </section>`;
}

function scheduleCard(child, rows) {
  const next = nextMeasurementDate(child, rows);
  if (!next) {
    return `
      <section class="rounded-xl border border-neutral-200 p-5 text-sm text-neutral-500 dark:border-neutral-800">
        Si kecil sudah melewati umur 5 tahun &mdash; batas tabel WHO Child Growth Standards.
      </section>`;
  }

  const inDays = daysBetween(todayISO(), next);
  const when =
    inDays < 0
      ? `<span class="${toneText('warn')}">Terlambat ${-inDays} hari</span>`
      : inDays === 0
        ? 'Hari ini'
        : `${inDays} hari lagi`;

  return `
    <section class="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
      <div>
        <p class="text-sm font-medium text-neutral-900 dark:text-white">⏰ Jadwal ukur berikutnya</p>
        <p class="mt-0.5 text-xs text-neutral-500">
          ~${formatDate(next)} (umur ${formatAge(child.birth_date, next)}) &middot; ${when}
        </p>
      </div>
      <a href="pertumbuhan.html" class="${BUTTON_PRIMARY}">+ Ukur sekarang</a>
    </section>`;
}

function pregnancyHistoryCard(usgCount) {
  if (!usgCount) return '';
  return `
    <section class="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
      <div>
        <p class="text-sm font-medium text-neutral-900 dark:text-white">🤰 Riwayat kehamilan</p>
        <p class="mt-0.5 text-xs text-neutral-500">${usgCount} catatan USG dari masa kandungan</p>
      </div>
      <div class="flex flex-wrap gap-2">
        <a href="tracker.html" class="${ACTION_BUTTON}">Catatan USG</a>
        <a href="grafik.html" class="${ACTION_BUTTON}">Grafik USG</a>
      </div>
    </section>`;
}

// Today's feeding at a glance. Silent if the feeding tables don't exist yet.
async function loadFeedingToday(child) {
  const day = todayISO();
  const [slotRes, logRes] = await Promise.all([
    db.from('feeding_slots').select('*').eq('child_id', child.id).eq('day', day).order('slot_time'),
    db.from('feeding_logs').select('*').eq('child_id', child.id).eq('day', day),
  ]);
  if (slotRes.error || logRes.error) return null;
  return { slots: slotRes.data || [], logs: logRes.data || [] };
}

function feedingCard(feeding) {
  if (!feeding) return '';
  const { slots, logs } = feeding;
  if (!slots.length && !logs.length) {
    return `
      <a href="menyusu.html" class="block rounded-xl border border-dashed border-neutral-300 p-5 text-sm text-neutral-500 transition hover:border-orange-500 hover:text-orange-500 dark:border-neutral-800">
        🍼 Atur jadwal minum susu &amp; pengingat &rarr;</a>`;
  }
  const t = dayTotals(slots, logs);
  const parts = [];
  if (t.targetMl || t.bottleCount) {
    parts.push(`🍼 ${formatMl(t.consumedMl)}${t.targetMl ? ` / ${formatMl(t.targetMl)}` : ''}`);
  }
  if (t.dbfPlanned || t.dbfCount) parts.push(`🤱 ${t.dbfCount}×${t.dbfPlanned ? ` / ${t.dbfPlanned}×` : ''} DBF`);
  const next = nextSlot(slots, logs);
  const nextText = next
    ? `Berikutnya ${hhmm(next.slot_time)} · ${next.kind === 'bottle' ? `Botol ${formatMl(next.target_ml)}` : 'DBF'}`
    : 'Semua jadwal hari ini sudah lewat';
  return `
    <a href="menyusu.html" class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-neutral-200 p-5 transition hover:border-orange-500 dark:border-neutral-800">
      <div>
        <p class="text-sm font-medium text-neutral-900 dark:text-white">Minum hari ini</p>
        <p class="mt-0.5 text-sm tabular-nums text-neutral-700 dark:text-neutral-300">${parts.join(' &middot; ')}</p>
        <p class="mt-0.5 text-xs text-neutral-500">${nextText}${t.shortMl && !next ? ` &middot; <span class="${toneText('warn')}">kurang ${formatMl(t.shortMl)}</span>` : ''}</p>
      </div>
      <span class="text-sm text-orange-500">Catat &rarr;</span>
    </a>`;
}

// Pumping (ASI perah): today's sessions + optional manual target.
const formatPumpMl = (value) =>
  `${Number(value || 0).toLocaleString('id-ID', { maximumFractionDigits: 1 })} ml`;

async function loadPumpingToday(child) {
  const start = new Date(`${todayISO()}T00:00:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const [logRes, settingRes, anyRes] = await Promise.all([
    db
      .from('pumping_logs')
      .select('pumped_at, left_ml, right_ml')
      .eq('child_id', child.id)
      .gte('pumped_at', start.toISOString())
      .lt('pumped_at', end.toISOString())
      .order('pumped_at'),
    db.from('pumping_settings').select('target_ml').eq('child_id', child.id).maybeSingle(),
    db.from('pumping_logs').select('id').eq('child_id', child.id).limit(1),
  ]);
  if (logRes.error || settingRes.error || anyRes.error) return null; // tables not set up yet
  return {
    logs: logRes.data || [],
    targetMl: Number(settingRes.data?.target_ml) || 0,
    hasAny: (anyRes.data || []).length > 0,
  };
}

function pumpingCard(pumping) {
  if (!pumping) return '';
  const { logs, targetMl, hasAny } = pumping;
  if (!logs.length && !hasAny) {
    return `
      <a href="pumping.html" class="block rounded-xl border border-dashed border-neutral-300 p-5 text-sm text-neutral-500 transition hover:border-orange-500 hover:text-orange-500 dark:border-neutral-800">
        💧 Mulai catat pumping &rarr;</a>`;
  }
  const amount = (l) => (Number(l.left_ml) || 0) + (Number(l.right_ml) || 0);
  const total = logs.reduce((sum, l) => sum + amount(l), 0);
  const last = logs[logs.length - 1];
  const main = logs.length
    ? `💧 ${formatPumpMl(total)}${targetMl ? ` / ${formatPumpMl(targetMl)}` : ''} &middot; ${logs.length} sesi`
    : `💧 0 ml${targetMl ? ` / ${formatPumpMl(targetMl)}` : ''}`;
  const sub = last
    ? `Terakhir ${timeOf(last.pumped_at)} &middot; ${formatPumpMl(amount(last))}`
    : 'Belum ada sesi hari ini';
  return `
    <a href="pumping.html" class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-neutral-200 p-5 transition hover:border-orange-500 dark:border-neutral-800">
      <div>
        <p class="text-sm font-medium text-neutral-900 dark:text-white">Pumping hari ini</p>
        <p class="mt-0.5 text-sm tabular-nums text-neutral-700 dark:text-neutral-300">${main}</p>
        <p class="mt-0.5 text-xs text-neutral-500">${sub}</p>
      </div>
      <span class="text-sm text-orange-500">Catat &rarr;</span>
    </a>`;
}

async function renderBorn(child) {
  const [{ data, error }, usgCount, feeding, pumping] = await Promise.all([
    db.from('child_measurements').select('*').eq('child_id', child.id).order('measurement_date', { ascending: true }),
    countUsg(child.id),
    loadFeedingToday(child),
    loadPumpingToday(child),
  ]);

  if (error) {
    dashboard.innerHTML = `<p class="text-sm text-orange-400">Gagal memuat data: ${escapeHtml(error.message)}</p>`;
    return;
  }

  const rows = data || [];
  const latest = rows[rows.length - 1];
  const trend = weightTrend(child, rows);
  const today = todayISO();

  dashboard.innerHTML = `
    <header class="mb-2">
      <p class="mb-3 text-xs font-medium uppercase tracking-[0.3em] text-neutral-500">${escapeHtml(childLabel(child))}</p>
      <h1 class="text-4xl font-semibold tracking-tight text-neutral-900 dark:text-white sm:text-5xl">
        ${formatAge(child.birth_date, today) === 'Lahir' ? 'Baru lahir' : formatAge(child.birth_date, today)}
      </h1>
      <p class="mt-2 text-sm text-neutral-500">Lahir ${formatDate(child.birth_date)}</p>
    </header>
    ${trend ? `<p class="rounded-lg bg-amber-500/10 px-4 py-3 text-sm ${toneText(trend.tone)}">${escapeHtml(trend.text)}</p>` : ''}
    ${feedingCard(feeding)}
    ${pumpingCard(pumping)}
    ${latestCard(child, latest)}
    ${scheduleCard(child, rows)}
    ${rows.length ? `<a href="grafik-anak.html" class="${BUTTON_SECONDARY} self-start">Lihat grafik pertumbuhan</a>` : ''}
    ${pregnancyHistoryCard(usgCount)}
    <p class="text-xs leading-relaxed text-neutral-500 dark:text-neutral-600">
      Status mengacu ke WHO Child Growth Standards &amp; Permenkes No. 2/2020. Bersifat indikatif,
      bukan diagnosis &mdash; konsultasikan dengan dokter/bidan.
    </p>`;
}

requireAuth().then(async (session) => {
  if (!session) return;
  let context;
  try {
    context = await loadChildContext();
  } catch (error) {
    renderNav('index', session.user.email);
    dashboard.innerHTML = `<p class="text-sm text-orange-400">Gagal memuat profil: ${escapeHtml(error.message)}</p>`;
    return;
  }

  const { children, active } = context;
  renderNav('index', session.user.email, { children, activeChild: active });

  if (!active) renderEmptyState();
  else if (active.status === 'pregnancy') renderPregnancy(active);
  else await renderBorn(active);
});
