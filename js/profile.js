import { db, requireAuth } from './db.js';
import { renderNav } from './nav.js';
import { loadChildren, pickActiveChild, setActiveChild, childLabel } from './children.js';
import { SEX_OPTIONS, formatAge, formatDate, todayISO, gestationalDaysAtBirth, daysBetween } from './child-growth.js';
import { escapeHtml, styleInputs, statusSetter, ACTION_BUTTON, ACTION_BUTTON_DANGER } from './ui.js';
import { initDatePickers, setDateValue } from './datepicker.js';

const list = document.getElementById('children-list');
const addButton = document.getElementById('add-child-btn');
const formSection = document.getElementById('form-section');
const formTitle = document.getElementById('form-title');
const form = document.getElementById('child-form');
const statusField = document.getElementById('status-field');
const pretermNote = document.getElementById('preterm-note');
const cancelButton = document.getElementById('cancel-btn');
const submitButton = form.querySelector('button[type="submit"]');
const showStatus = statusSetter(document.getElementById('status-bar'));

const field = (name) => form.elements[name];

let session = null;
let children = [];
let usgCounts = {};
// mode: 'add' | 'edit' | 'birth'
let formState = { mode: 'add', child: null };
let gaAutoFilled = false;

styleInputs();
initDatePickers(form);

// ---------------------------------------------------------------------------
// List

function childSubtitle(child) {
  if (child.status === 'pregnancy') {
    const days = daysBetween(child.hpht, todayISO());
    return `Dalam kandungan · ${Math.floor(days / 7)} minggu ${days % 7} hari`;
  }
  const sex = SEX_OPTIONS[child.sex] || '';
  return `${sex} · ${formatAge(child.birth_date, todayISO())} · lahir ${formatDate(child.birth_date)}`;
}

function renderList() {
  if (!children.length) {
    list.innerHTML = `
      <p class="rounded-xl border border-dashed border-neutral-300 px-6 py-10 text-center text-sm text-neutral-500 dark:border-neutral-800">
        Belum ada data anak. Tambahkan dulu lewat tombol di bawah.
      </p>`;
    return;
  }

  list.innerHTML = children
    .map((child) => {
      const usg = usgCounts[child.id] || 0;
      const actions = [
        `<button data-action="edit" data-id="${child.id}" class="${ACTION_BUTTON}">Edit</button>`,
        `<button data-action="delete" data-id="${child.id}" class="${ACTION_BUTTON_DANGER}">Hapus</button>`,
      ].join('');

      return `
      <article class="rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 class="font-medium text-neutral-900 dark:text-white">${escapeHtml(childLabel(child))}</h3>
            <p class="mt-0.5 text-xs text-neutral-500">${escapeHtml(childSubtitle(child))}</p>
          </div>
          <div class="flex items-center gap-2">${actions}</div>
        </div>
        ${
          child.status === 'pregnancy'
            ? `<button data-action="birth" data-id="${child.id}"
                class="mt-4 rounded-full bg-orange-500 px-4 py-1.5 text-xs font-medium text-neutral-950 transition hover:bg-orange-400">
                👶 Sudah lahir? Isi data kelahiran</button>`
            : ''
        }
        ${
          child.status === 'born' && usg
            ? `<a href="tracker.html?child=${child.id}" class="mt-3 inline-block text-xs text-neutral-500 underline underline-offset-2 transition hover:text-orange-500">
                Riwayat kehamilan (${usg} USG) &rarr;</a>`
            : ''
        }
      </article>`;
    })
    .join('');
}

// ---------------------------------------------------------------------------
// Form

function visibleTokens() {
  const { mode, child } = formState;
  if (mode === 'birth') return ['born', 'birth-measure'];
  if (mode === 'edit') return child.status === 'pregnancy' ? ['pregnancy'] : ['born', 'hpht-optional'];
  const status = form.querySelector('input[name="status"]:checked').value;
  return status === 'pregnancy' ? ['pregnancy'] : ['born', 'hpht-optional', 'birth-measure'];
}

function applyVisibility() {
  const tokens = visibleTokens();
  form.querySelectorAll('[data-show]').forEach((el) => {
    const show = el.dataset.show.split(' ').some((t) => tokens.includes(t));
    el.classList.toggle('hidden', !show);
  });
  statusField.classList.toggle('hidden', formState.mode !== 'add');
  updateGestation();
}

/** Fill "usia kehamilan saat lahir" from HPHT, unless the user typed their own. */
function updateGestation() {
  const hpht = field('hpht').value || formState.child?.hpht;
  const birth = field('birth_date').value;
  const gaInput = field('gestational_weeks_at_birth');
  const days = gestationalDaysAtBirth(hpht, birth);
  const hint = document.getElementById('ga-hint');
  const weeks = days == null ? null : Math.floor(days / 7);

  if (gaInput.value === '' || gaAutoFilled) {
    if (weeks != null && weeks >= 22 && weeks <= 44) {
      gaInput.value = weeks;
      gaAutoFilled = true;
      hint.textContent = `Dihitung dari HPHT: ${weeks} minggu ${days % 7} hari. Bisa diubah.`;
    } else {
      if (gaAutoFilled) gaInput.value = '';
      gaAutoFilled = false;
      // HPHT + birth date giving <22 or >44 weeks means one of the dates is off.
      hint.textContent =
        weeks != null && birth
          ? `HPHT ke tanggal lahir = ${weeks} minggu, tidak masuk akal. Cek lagi tanggalnya.`
          : 'Kosongkan kalau tidak tahu (dianggap cukup bulan).';
    }
  }

  const ga = Number(gaInput.value);
  const bornVisible = visibleTokens().includes('born');
  pretermNote.classList.toggle('hidden', !(bornVisible && gaInput.value !== '' && ga < 37));
}

function openForm(mode, child = null) {
  formState = { mode, child };
  form.reset();
  gaAutoFilled = false;
  showStatus('');
  document.getElementById('ga-hint').textContent = 'Kosongkan kalau tidak tahu (dianggap cukup bulan).';

  formTitle.textContent =
    mode === 'add' ? 'Tambah anak' : mode === 'birth' ? `Data kelahiran ${childLabel(child)}` : `Edit ${childLabel(child)}`;

  if (child) {
    field('name').value = child.name || '';
    field('gestational_weeks_at_birth').value = child.gestational_weeks_at_birth ?? '';
    if (child.sex) form.querySelector(`input[name="sex"][value="${child.sex}"]`).checked = true;
  }
  // form.reset() doesn't reach flatpickr's visible input, so always set both.
  setDateValue(field('hpht'), child?.hpht);
  setDateValue(field('birth_date'), child?.birth_date);

  applyVisibility();
  formSection.classList.remove('hidden');
  formSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function closeForm() {
  formSection.classList.add('hidden');
  const url = new URL(window.location.href);
  url.search = '';
  history.replaceState(null, '', url);
}

const numberOrNull = (name) => (field(name).value === '' ? null : Number(field(name).value));

function readPayload() {
  const tokens = visibleTokens();
  const born = tokens.includes('born');
  const sex = form.querySelector('input[name="sex"]:checked')?.value || formState.child?.sex || null;

  const payload = {
    name: field('name').value.trim() || null,
    hpht: field('hpht').value || formState.child?.hpht || null,
    updated_at: new Date().toISOString(),
  };

  if (born) {
    Object.assign(payload, {
      status: 'born',
      birth_date: field('birth_date').value,
      sex,
      gestational_weeks_at_birth: numberOrNull('gestational_weeks_at_birth'),
    });
  } else {
    payload.status = 'pregnancy';
  }

  return { payload, born, birthMeasure: tokens.includes('birth-measure') };
}

function validate({ payload, born }) {
  if (!born && !payload.hpht) return 'HPHT wajib diisi.';
  if (born) {
    if (!payload.birth_date) return 'Tanggal lahir wajib diisi.';
    if (payload.birth_date > todayISO()) return 'Tanggal lahir tidak boleh di masa depan.';
    if (!payload.sex) return 'Pilih jenis kelamin.';
    const ga = payload.gestational_weeks_at_birth;
    if (ga != null && (ga < 22 || ga > 44)) return 'Usia kehamilan saat lahir harus 22–44 minggu.';
  }
  return null;
}

async function handleSubmit(event) {
  event.preventDefault();
  const data = readPayload();
  const problem = validate(data);
  if (problem) {
    showStatus(problem, 'error');
    return;
  }

  submitButton.disabled = true;
  showStatus('Menyimpan...');

  const { mode, child } = formState;
  const query =
    mode === 'add'
      ? db.from('children').insert({ ...data.payload, user_id: session.user.id }).select().single()
      : db.from('children').update(data.payload).eq('id', child.id).select().single();

  const { data: saved, error } = await query;
  if (error) {
    submitButton.disabled = false;
    showStatus(`Gagal menyimpan: ${error.message}`, 'error');
    return;
  }

  if (data.birthMeasure) {
    const measurement = {
      user_id: session.user.id,
      child_id: saved.id,
      measurement_date: saved.birth_date,
      weight_kg: numberOrNull('birth_weight'),
      length_cm: numberOrNull('birth_length'),
      length_position: numberOrNull('birth_length') == null ? null : 'recumbent',
      head_circumference_cm: numberOrNull('birth_hc'),
      notes: 'Ukuran saat lahir',
    };
    if (measurement.weight_kg != null || measurement.length_cm != null || measurement.head_circumference_cm != null) {
      const { error: mError } = await db.from('child_measurements').insert(measurement);
      if (mError) {
        submitButton.disabled = false;
        showStatus(`Data anak tersimpan, tapi ukuran lahir gagal: ${mError.message}`, 'error');
        return;
      }
    }
  }

  setActiveChild(saved.id);
  // Becoming "born" changes the whole menu, so land on the new Home.
  if (data.born && (mode === 'birth' || mode === 'add')) {
    window.location.href = 'index.html';
    return;
  }

  submitButton.disabled = false;
  closeForm();
  await refresh();
}

async function handleListClick(event) {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const child = children.find((c) => c.id === button.dataset.id);
  if (!child) return;

  if (button.dataset.action === 'edit') openForm('edit', child);
  if (button.dataset.action === 'birth') openForm('birth', child);
  if (button.dataset.action === 'delete') {
    const sure = confirm(`Hapus ${childLabel(child)} beserta SEMUA data pengukuran & USG-nya? Tidak bisa dibatalkan.`);
    if (!sure) return;
    const { error } = await db.from('children').delete().eq('id', child.id);
    if (error) {
      alert(`Gagal menghapus: ${error.message}`);
      return;
    }
    await refresh();
  }
}

async function refresh() {
  try {
    children = await loadChildren();
  } catch (error) {
    list.innerHTML = `<p class="text-sm text-orange-400">Gagal memuat: ${escapeHtml(error.message)}</p>`;
    return;
  }

  const { data: usgRows } = await db.from('measurements').select('child_id');
  usgCounts = {};
  (usgRows || []).forEach((r) => {
    if (r.child_id) usgCounts[r.child_id] = (usgCounts[r.child_id] || 0) + 1;
  });

  const active = pickActiveChild(children);
  renderNav('profile', session.user.email, { children, activeChild: active });
  renderList();
}

requireAuth().then(async (s) => {
  if (!s) return;
  session = s;
  await refresh();

  list.addEventListener('click', handleListClick);
  addButton.addEventListener('click', () => openForm('add'));
  cancelButton.addEventListener('click', closeForm);
  form.addEventListener('submit', handleSubmit);
  form.addEventListener('change', (e) => {
    if (e.target.name === 'status') applyVisibility();
    if (e.target.name === 'gestational_weeks_at_birth') gaAutoFilled = false;
    updateGestation();
  });
  form.addEventListener('input', (e) => {
    if (e.target.name === 'gestational_weeks_at_birth') gaAutoFilled = false;
  });

  // Deep links from Home: ?born=<id> opens the birth form, ?new=1 the add form.
  const params = new URLSearchParams(window.location.search);
  const bornId = params.get('born');
  const target = bornId && children.find((c) => c.id === bornId && c.status === 'pregnancy');
  if (target) openForm('birth', target);
  else if (params.get('new') || !children.length) openForm('add');
});
