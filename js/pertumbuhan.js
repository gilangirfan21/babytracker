import { db, requireAuth } from './db.js';
import { renderNav } from './nav.js';
import { loadChildContext, childLabel, countUsg, renderPhaseTabs } from './children.js';
import {
  assessMeasurement,
  assessIndicator,
  formatAge,
  formatDate,
  todayISO,
  daysBetween,
  defaultPosition,
  usesCorrectedAge,
  MAX_AGE_DAYS,
} from './child-growth.js';
import { escapeHtml, styleInputs, statusSetter, toneBadge, formatNumber, ACTION_BUTTON, ACTION_BUTTON_DANGER } from './ui.js';
import { initDatePickers, setDateValue } from './datepicker.js';
import { confirmDialog } from './dialog.js';

const form = document.getElementById('growth-form');
const formTitle = document.getElementById('form-title');
const agePreview = document.getElementById('age-preview');
const historyList = document.getElementById('history-list');
const cancelEdit = document.getElementById('cancel-edit');
const submitButton = form.querySelector('button[type="submit"]');
const showStatus = statusSetter(document.getElementById('status-bar'));
const field = (name) => form.elements[name];

const PLACE_LABEL = { posyandu: 'Posyandu', dokter: 'Dokter / klinik', rumah: 'Rumah', lainnya: 'Lainnya' };

let session = null;
let child = null;
let rows = [];
let editingId = null;
let positionTouched = false;

// ---------------------------------------------------------------------------
// Form helpers

function setPosition(value) {
  const radio = form.querySelector(`input[name="length_position"][value="${value}"]`);
  if (radio) radio.checked = true;
}

function updateAgePreview() {
  const date = field('measurement_date').value;
  if (!date) {
    agePreview.textContent = '';
    return;
  }
  const ageDays = daysBetween(child.birth_date, date);
  if (ageDays < 0) {
    agePreview.textContent = 'Tanggal sebelum tanggal lahir.';
    return;
  }
  let text = `Umur saat diukur: ${formatAge(child.birth_date, date)}`;
  if (usesCorrectedAge(child, date)) text += ' (dinilai dengan umur koreksi)';
  if (ageDays > MAX_AGE_DAYS) text += ' — di luar tabel WHO 0–5 tahun';
  agePreview.textContent = text;
  if (!positionTouched) setPosition(defaultPosition(ageDays));
}

function resetForm() {
  editingId = null;
  positionTouched = false;
  form.reset();
  setDateValue(field('measurement_date'), todayISO());
  formTitle.textContent = 'Tambah pengukuran';
  submitButton.textContent = 'Simpan';
  cancelEdit.classList.add('hidden');
  updateAgePreview();
}

function startEdit(row) {
  editingId = row.id;
  positionTouched = true;
  form.reset();
  setDateValue(field('measurement_date'), row.measurement_date);
  field('weight_kg').value = row.weight_kg ?? '';
  field('length_cm').value = row.length_cm ?? '';
  field('head_circumference_cm').value = row.head_circumference_cm ?? '';
  field('place').value = row.place || '';
  field('notes').value = row.notes || '';
  setPosition(row.length_position || defaultPosition(daysBetween(child.birth_date, row.measurement_date)));
  formTitle.textContent = `Edit pengukuran ${formatDate(row.measurement_date)}`;
  submitButton.textContent = 'Simpan perubahan';
  cancelEdit.classList.remove('hidden');
  updateAgePreview();
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

const numberOrNull = (name) => (field(name).value === '' ? null : Number(field(name).value));

function readPayload() {
  const length = numberOrNull('length_cm');
  return {
    user_id: session.user.id,
    child_id: child.id,
    measurement_date: field('measurement_date').value,
    weight_kg: numberOrNull('weight_kg'),
    length_cm: length,
    length_position: length == null ? null : form.querySelector('input[name="length_position"]:checked')?.value || 'recumbent',
    head_circumference_cm: numberOrNull('head_circumference_cm'),
    place: field('place').value || null,
    notes: field('notes').value.trim() || null,
  };
}

function hardProblem(p) {
  if (!p.measurement_date) return 'Tanggal ukur wajib diisi.';
  if (p.measurement_date > todayISO()) return 'Tanggal ukur tidak boleh di masa depan.';
  if (p.measurement_date < child.birth_date) return 'Tanggal ukur sebelum tanggal lahir.';
  if (p.weight_kg == null) return 'Berat badan wajib diisi.';
  if (!(p.weight_kg > 0 && p.weight_kg < 60)) return 'Berat badan harus antara 0–60 kg.';
  if (p.length_cm != null && !(p.length_cm > 20 && p.length_cm < 150)) return 'Panjang/tinggi harus antara 20–150 cm.';
  if (p.head_circumference_cm != null && !(p.head_circumference_cm > 20 && p.head_circumference_cm < 70)) {
    return 'Lingkar kepala harus antara 20–70 cm.';
  }
  return null;
}

/** Things that are possible but usually a typo — ask before saving. */
function softWarnings(p) {
  const warnings = assessMeasurement(child, p)
    .filter((a) => a.implausible)
    .map((a) => `${a.short} ${formatNumber(a.value)} ${a.unit} sangat jauh dari kurva WHO`);

  const previous = rows
    .filter((r) => r.id !== editingId && r.weight_kg != null && r.measurement_date < p.measurement_date)
    .pop();
  if (previous) {
    const gap = daysBetween(previous.measurement_date, p.measurement_date);
    const change = (p.weight_kg - previous.weight_kg) / previous.weight_kg;
    if (gap <= 60 && Math.abs(change) > 0.3) {
      warnings.push(`Berat berubah ${Math.round(change * 100)}% dari ${formatNumber(previous.weight_kg)} kg (${gap} hari lalu)`);
    }
  }
  return warnings;
}

async function handleSubmit(event) {
  event.preventDefault();
  const payload = readPayload();

  const problem = hardProblem(payload);
  if (problem) {
    showStatus(problem, 'error');
    return;
  }

  const warnings = softWarnings(payload);
  if (warnings.length && !(await confirmDialog(`- ${warnings.join('\n- ')}`, { title: 'Yakin datanya benar?', confirmText: 'Ya, simpan', cancelText: 'Cek lagi' }))) return;

  submitButton.disabled = true;
  showStatus('Menyimpan...');

  const query = editingId
    ? db.from('child_measurements').update(payload).eq('id', editingId)
    : db.from('child_measurements').insert(payload);
  const { error } = await query;
  submitButton.disabled = false;

  if (error) {
    showStatus(`Gagal menyimpan: ${error.message}`, 'error');
    return;
  }

  const wfa = assessIndicator('wfa', child, payload);
  resetForm();
  showStatus(wfa ? `Tersimpan · Berat ${wfa.percentile} · ${wfa.status}` : 'Tersimpan.', 'success');
  await loadHistory();
}

// ---------------------------------------------------------------------------
// History

function renderHistory() {
  if (!rows.length) {
    historyList.innerHTML = `
      <p class="rounded-xl border border-dashed border-neutral-300 px-6 py-12 text-center text-sm text-neutral-500 dark:border-neutral-800 dark:text-neutral-600">
        Belum ada data. Tambah pengukuran pertama lewat form di atas.
      </p>`;
    return;
  }

  historyList.innerHTML = rows
    .slice()
    .reverse()
    .map((row) => {
      const assessments = assessMeasurement(child, row);
      const meta = [formatAge(child.birth_date, row.measurement_date), PLACE_LABEL[row.place]].filter(Boolean).join(' · ');
      const items = assessments
        .map(
          (a) => `
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-neutral-100 px-4 py-2.5 dark:bg-neutral-900/60">
            <p class="text-sm text-neutral-700 dark:text-neutral-200">
              ${a.short} <span class="text-neutral-500">&middot;</span>
              <span class="tabular-nums">${formatNumber(a.value)} ${a.unit}</span>
              <span class="text-xs text-neutral-500">(${a.percentile})</span>
              ${a.indicator === 'lhfa' && row.length_position === 'standing' ? '<span class="text-xs text-neutral-500">berdiri</span>' : ''}
            </p>
            ${toneBadge(a.tone, a.status)}
          </div>`
        )
        .join('');

      return `
      <article class="rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
        <header class="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 class="font-medium text-neutral-900 dark:text-white">${formatDate(row.measurement_date)}</h3>
            <p class="text-xs text-neutral-500">${escapeHtml(meta)}</p>
          </div>
          <div class="flex items-center gap-2">
            <button data-edit="${row.id}" class="${ACTION_BUTTON}">Edit</button>
            <button data-delete="${row.id}" class="${ACTION_BUTTON_DANGER}">Hapus</button>
          </div>
        </header>
        <div class="mt-4 space-y-2">
          ${items || '<p class="text-sm text-neutral-500">Di luar rentang tabel WHO.</p>'}
        </div>
        ${row.notes ? `<p class="mt-4 border-t border-neutral-200 pt-3 text-sm text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">${escapeHtml(row.notes)}</p>` : ''}
      </article>`;
    })
    .join('');
}

async function loadHistory() {
  const { data, error } = await db
    .from('child_measurements')
    .select('*')
    .eq('child_id', child.id)
    .order('measurement_date', { ascending: true });

  if (error) {
    showStatus(`Gagal memuat data: ${error.message}`, 'error');
    return;
  }
  rows = data || [];
  renderHistory();
}

async function handleHistoryClick(event) {
  const editId = event.target.dataset.edit;
  const deleteId = event.target.dataset.delete;

  if (editId) {
    const row = rows.find((r) => r.id === editId);
    if (row) startEdit(row);
    return;
  }

  if (deleteId && (await confirmDialog('Data pengukuran ini akan dihapus permanen.', { title: 'Hapus pengukuran?', confirmText: 'Hapus', danger: true }))) {
    const { error } = await db.from('child_measurements').delete().eq('id', deleteId);
    if (error) {
      showStatus(`Gagal menghapus: ${error.message}`, 'error');
      return;
    }
    if (editingId === deleteId) resetForm();
    showStatus('Data dihapus.', 'success');
    await loadHistory();
  }
}

requireAuth().then(async (s) => {
  if (!s) return;
  session = s;

  const { children, active } = await loadChildContext();
  renderNav('pertumbuhan', s.user.email, { children, activeChild: active });

  if (!active || active.status !== 'born') {
    document.getElementById('no-child').classList.remove('hidden');
    return;
  }

  child = active;
  renderPhaseTabs('growth', await countUsg(child.id), { growthHref: 'pertumbuhan.html', pregnancyHref: 'tracker.html' });
  document.getElementById('page-title').textContent = `Pertumbuhan ${childLabel(child)}`;
  document.getElementById('content').classList.remove('hidden');
  styleInputs();
  initDatePickers(form);
  resetForm();

  form.addEventListener('submit', handleSubmit);
  field('measurement_date').addEventListener('change', updateAgePreview);
  form.querySelectorAll('input[name="length_position"]').forEach((r) =>
    r.addEventListener('change', () => (positionTouched = true))
  );
  cancelEdit.addEventListener('click', () => {
    resetForm();
    showStatus('');
  });
  historyList.addEventListener('click', handleHistoryClick);

  await loadHistory();
});
