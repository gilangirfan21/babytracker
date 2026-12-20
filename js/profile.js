import { db, requireAuth } from './db.js';
import { renderNav } from './nav.js';
import { loadChildren, pickActiveChild, setActiveChild, childLabel } from './children.js';
import { SEX_OPTIONS, formatAge, formatDate, todayISO, gestationalDaysAtBirth, daysBetween } from './child-growth.js';
import { escapeHtml, styleInputs, statusSetter, ACTION_BUTTON, ACTION_BUTTON_DANGER, INPUT_CLASS } from './ui.js';
import { initDatePickers, setDateValue } from './datepicker.js';
import { confirmDialog, alertDialog } from './dialog.js';

const list = document.getElementById('children-list');
const addButton = document.getElementById('add-child-btn');
const formSection = document.getElementById('form-section');
const formTitle = document.getElementById('form-title');
const form = document.getElementById('child-form');
const statusField = document.getElementById('status-field');
const pretermNote = document.getElementById('preterm-note');
const pregnancyHint = document.getElementById('pregnancy-hint');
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
// Id of the born child whose "gabungkan data kehamilan" panel is open, if any.
let mergeFor = null;
// Sharing (sharing.sql). Unavailable until that script has been run.
let sharingAvailable = false;
let membersByChild = {};
let invitesByChild = {};
const membersOpen = new Set();

const me = () => session.user.id;

function isOwner(child) {
  const mine = (membersByChild[child.id] || []).find((m) => m.user_id === me());
  return mine ? mine.role === 'owner' : child.user_id === me();
}

const pregnancies = () => children.filter((c) => c.status === 'pregnancy');

function pregnancyOptionLabel(child) {
  const usg = usgCounts[child.id] || 0;
  return `${childLabel(child)} · HPHT ${formatDate(child.hpht)} · ${usg} USG`;
}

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

/**
 * For a born child: link a pregnancy that was recorded as a separate child
 * (e.g. "Tambah anak" used instead of "Sudah lahir?") back to this child.
 */
function mergeSection(child) {
  // Merging deletes the pregnancy record, which only its owner may do.
  const candidates = pregnancies().filter(isOwner);
  if (!candidates.length) return '';

  if (mergeFor !== child.id) {
    return `
      <div>
        <button data-action="merge-open" data-id="${child.id}"
          class="mt-3 text-xs text-neutral-500 underline underline-offset-2 transition hover:text-orange-500">
          🔗 Gabungkan data kehamilan</button>
      </div>`;
  }

  const options = candidates
    .map((p) => `<option value="${p.id}">${escapeHtml(pregnancyOptionLabel(p))}</option>`)
    .join('');
  const name = escapeHtml(childLabel(child));
  return `
    <div class="mt-4 space-y-3 rounded-lg border border-orange-500/40 bg-orange-500/5 p-4">
      <p class="text-sm text-neutral-700 dark:text-neutral-300">
        Data kandungan mana yang sebenarnya adalah <strong>${name}</strong>? Semua catatan USG-nya akan
        dipindah ke ${name}, lalu data kandungan itu dihapus.
      </p>
      <select id="merge-source" aria-label="Pilih data kandungan" class="${INPUT_CLASS}">${options}</select>
      <div class="flex flex-wrap gap-2">
        <button data-action="merge-confirm" data-id="${child.id}"
          class="rounded-full bg-orange-500 px-4 py-1.5 text-xs font-medium text-neutral-950 transition hover:bg-orange-400 disabled:opacity-50">
          Gabungkan</button>
        <button data-action="merge-cancel" data-id="${child.id}" class="${ACTION_BUTTON}">Batal</button>
      </div>
    </div>`;
}

/** Move `pregnancy`'s records onto `born`, fill gaps in `born`, then drop `pregnancy`. */
async function mergePregnancy(born, pregnancy) {
  // USG first: if this fails nothing has changed yet.
  const { error: usgError } = await db.from('measurements').update({ child_id: born.id }).eq('child_id', pregnancy.id);
  if (usgError) return `Gagal memindah USG: ${usgError.message}`;

  // A pregnancy shouldn't have growth rows, but move any so the delete can't take them.
  const { error: growthError } = await db
    .from('child_measurements')
    .update({ child_id: born.id })
    .eq('child_id', pregnancy.id);
  if (growthError) return `USG sudah pindah, tapi pengukuran gagal dipindah: ${growthError.message}`;

  // Keep what the pregnancy record knew that the born record doesn't.
  const patch = {};
  if (!born.hpht && pregnancy.hpht) patch.hpht = pregnancy.hpht;
  if (!born.name && pregnancy.name) patch.name = pregnancy.name;
  if (born.gestational_weeks_at_birth == null && pregnancy.hpht) {
    const days = gestationalDaysAtBirth(pregnancy.hpht, born.birth_date);
    const weeks = days == null ? null : Math.floor(days / 7);
    if (weeks != null && weeks >= 22 && weeks <= 44) patch.gestational_weeks_at_birth = weeks;
  }
  if (Object.keys(patch).length) {
    patch.updated_at = new Date().toISOString();
    const { error } = await db.from('children').update(patch).eq('id', born.id);
    if (error) return `USG sudah pindah, tapi data HPHT gagal disalin: ${error.message}`;
  }

  const { error: deleteError } = await db.from('children').delete().eq('id', pregnancy.id);
  if (deleteError) return `USG sudah pindah, tapi data kandungan lama gagal dihapus: ${deleteError.message}`;
  return null;
}

async function handleMergeConfirm(born, button) {
  const source = children.find((c) => c.id === document.getElementById('merge-source')?.value);
  if (!source) return;
  const usg = usgCounts[source.id] || 0;
  const sure = await confirmDialog(
    `Catatan USG "${childLabel(source)}" (${usg} USG) pindah ke ${childLabel(born)}, lalu data kandungan "${childLabel(source)}" dihapus.`,
    { title: `Gabungkan ke ${childLabel(born)}?`, confirmText: 'Gabungkan' }
  );
  if (!sure) return;

  button.disabled = true;
  const problem = await mergePregnancy(born, source);
  if (problem) await alertDialog(problem, { title: 'Gabung belum selesai', error: true });
  mergeFor = null;
  setActiveChild(born.id);
  await refresh();
}

// ---------------------------------------------------------------------------
// Members & notification recipients

function membersSection(child, owner) {
  if (!sharingAvailable) return '';
  const members = membersByChild[child.id] || [];
  const invites = invitesByChild[child.id] || [];
  const open = membersOpen.has(child.id);
  const toggle = `
    <button data-action="members" data-id="${child.id}"
      class="mt-3 block text-xs text-neutral-500 underline underline-offset-2 transition hover:text-orange-500">
      👥 Anggota &amp; notifikasi (${members.length})${open ? ' ▴' : ' ▾'}</button>`;
  if (!open) return toggle;

  const rows = members
    .map((m) => {
      const self = m.user_id === me();
      const canNotify = owner || self;
      const canRemove = owner && m.role !== 'owner';
      return `
        <div class="flex flex-wrap items-center justify-between gap-3 py-2">
          <div class="min-w-0">
            <p class="truncate text-sm text-neutral-900 dark:text-white">
              ${escapeHtml(m.email || 'akun tanpa email')}${self ? ' <span class="text-neutral-500">(kamu)</span>' : ''}
            </p>
            <p class="text-xs text-neutral-500">${m.role === 'owner' ? 'Pemilik' : 'Anggota'}</p>
          </div>
          <div class="flex items-center gap-3">
            <label class="flex items-center gap-1.5 text-xs text-neutral-600 dark:text-neutral-400">
              <input type="checkbox" data-notify="${m.user_id}" data-id="${child.id}" class="accent-orange-500"
                ${m.notify ? 'checked' : ''} ${canNotify ? '' : 'disabled'} /> Notif
            </label>
            ${canRemove ? `<button data-action="remove-member" data-id="${child.id}" data-user="${m.user_id}" class="${ACTION_BUTTON_DANGER}">Keluarkan</button>` : ''}
          </div>
        </div>`;
    })
    .join('');

  const pending = invites
    .map(
      (i) => `
        <div class="flex flex-wrap items-center justify-between gap-3 py-2">
          <div>
            <p class="text-sm text-neutral-900 dark:text-white">${escapeHtml(i.email)}</p>
            <p class="text-xs text-neutral-500">Menunggu dia masuk dengan email ini</p>
          </div>
          <button data-action="cancel-invite" data-id="${child.id}" data-invite="${i.id}" class="${ACTION_BUTTON}">Batal</button>
        </div>`
    )
    .join('');

  const inviteForm = owner
    ? `
      <div class="mt-3 flex flex-wrap gap-2">
        <input type="email" data-invite-input="${child.id}" placeholder="email ayah / pengasuh" aria-label="Email yang diundang"
          class="${INPUT_CLASS.replace('mt-2 ', '')} min-w-0 flex-1" />
        <button data-action="invite" data-id="${child.id}"
          class="rounded-full bg-orange-500 px-4 py-2 text-xs font-medium text-neutral-950 transition hover:bg-orange-400">Undang</button>
      </div>
      <p class="mt-2 text-xs text-neutral-500">
        Minta dia daftar/masuk pakai email itu (emailnya harus sudah dikonfirmasi). Anaknya otomatis muncul di akunnya,
        dan dia bisa ikut mencatat. Centang <strong>Notif</strong> untuk siapa saja yang dapat pengingat minum.
      </p>`
    : '';

  return `
    ${toggle}
    <div class="mt-3 rounded-lg border border-neutral-200 px-4 py-2 dark:border-neutral-800">
      <div class="divide-y divide-neutral-200 dark:divide-neutral-800">${rows}${pending}</div>
      ${inviteForm}
    </div>`;
}

async function inviteMember(child) {
  const input = list.querySelector(`[data-invite-input="${child.id}"]`);
  const email = (input?.value || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    await alertDialog('Cek lagi penulisan emailnya.', { title: 'Email belum valid', error: true });
    return;
  }
  if ((membersByChild[child.id] || []).some((m) => m.email === email)) {
    await alertDialog(`${email} sudah bisa melihat data anak ini.`, { title: 'Sudah jadi anggota' });
    return;
  }
  const { error } = await db.from('child_invites').insert({ child_id: child.id, email, invited_by: me() });
  if (error) {
    await alertDialog(
      error.code === '23505' ? `${email} sudah diundang, tinggal tunggu dia login.` : error.message,
      { title: error.code === '23505' ? 'Sudah diundang' : 'Gagal mengundang', error: error.code !== '23505' }
    );
    return;
  }
  await refresh();
}

async function handleNotifyChange(event) {
  const box = event.target.closest('input[data-notify]');
  if (!box) return;
  const { error } = await db
    .from('child_members')
    .update({ notify: box.checked })
    .eq('child_id', box.dataset.id)
    .eq('user_id', box.dataset.notify);
  if (error) {
    box.checked = !box.checked;
    await alertDialog(error.message, { title: 'Gagal menyimpan', error: true });
    return;
  }
  const member = (membersByChild[box.dataset.id] || []).find((m) => m.user_id === box.dataset.notify);
  if (member) member.notify = box.checked;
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
      const owner = isOwner(child);
      const actions = [
        `<button data-action="edit" data-id="${child.id}" class="${ACTION_BUTTON}">Edit</button>`,
        owner
          ? `<button data-action="delete" data-id="${child.id}" class="${ACTION_BUTTON_DANGER}">Hapus</button>`
          : `<button data-action="leave" data-id="${child.id}" class="${ACTION_BUTTON_DANGER}">Keluar</button>`,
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
        ${child.status === 'born' ? mergeSection(child) : ''}
        ${membersSection(child, owner)}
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
  updatePregnancyHint();
  updateGestation();
}

/** True when the add form is about to create a born child while a pregnancy is on record. */
function addingBornBesidePregnancy() {
  return formState.mode === 'add' && visibleTokens().includes('born') && pregnancies().length > 0;
}

// Most likely the user means the baby from that pregnancy: offer the birth form
// instead, so the USG history stays with the child.
function updatePregnancyHint() {
  if (!addingBornBesidePregnancy()) {
    pregnancyHint.classList.add('hidden');
    pregnancyHint.innerHTML = '';
    return;
  }
  const buttons = pregnancies()
    .map(
      (p) => `<button type="button" data-birth-from="${p.id}"
        class="rounded-full bg-orange-500 px-4 py-1.5 text-xs font-medium text-neutral-950 transition hover:bg-orange-400">
        Ya, ini ${escapeHtml(childLabel(p))} &rarr; isi data kelahiran</button>`
    )
    .join('');
  pregnancyHint.innerHTML = `
    <p><strong>Ini anak yang tadinya di kandungan?</strong></p>
    <p class="mt-1">
      Masih ada data kandungan yang tercatat. Kalau ini anak yang sama, isi data kelahirannya dari situ
      supaya riwayat USG ikut tersambung. Kalau ini anak lain, lanjutkan saja form ini.
    </p>
    <div class="mt-3 flex flex-wrap gap-2">${buttons}</div>`;
  pregnancyHint.classList.remove('hidden');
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
  if (addingBornBesidePregnancy()) {
    const names = pregnancies().map(childLabel).join(', ');
    const sure = await confirmDialog(
      'Kalau anak yang sama, batalkan lalu pakai tombol "Ya, ini … → isi data kelahiran" supaya riwayat USG ikut.',
      { title: `Yakin ini anak lain, bukan "${names}"?`, confirmText: 'Ya, anak lain' }
    );
    if (!sure) return;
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
  if (button.dataset.action === 'merge-open' || button.dataset.action === 'merge-cancel') {
    mergeFor = button.dataset.action === 'merge-open' ? child.id : null;
    renderList();
  }
  if (button.dataset.action === 'merge-confirm') await handleMergeConfirm(child, button);
  if (button.dataset.action === 'members') {
    if (membersOpen.has(child.id)) membersOpen.delete(child.id);
    else membersOpen.add(child.id);
    renderList();
  }
  if (button.dataset.action === 'invite') await inviteMember(child);
  if (button.dataset.action === 'cancel-invite') {
    const { error } = await db.from('child_invites').delete().eq('id', button.dataset.invite);
    if (error) await alertDialog(error.message, { title: 'Gagal membatalkan', error: true });
    await refresh();
  }
  if (button.dataset.action === 'remove-member') {
    const member = (membersByChild[child.id] || []).find((m) => m.user_id === button.dataset.user);
    if (!(await confirmDialog(`${member?.email || 'Anggota ini'} tidak bisa melihat data ${childLabel(child)} lagi.`, { title: 'Keluarkan anggota?', confirmText: 'Keluarkan', danger: true }))) return;
    const { error } = await db.from('child_members').delete().eq('child_id', child.id).eq('user_id', button.dataset.user);
    if (error) await alertDialog(error.message, { title: 'Gagal', error: true });
    await refresh();
  }
  if (button.dataset.action === 'leave') {
    if (!(await confirmDialog('Data anak tetap ada di akun pemiliknya.', { title: `Keluar dari ${childLabel(child)}?`, confirmText: 'Keluar', danger: true }))) return;
    const { error } = await db.from('child_members').delete().eq('child_id', child.id).eq('user_id', me());
    if (error) {
      await alertDialog(error.message, { title: 'Gagal keluar', error: true });
      return;
    }
    await refresh();
  }
  if (button.dataset.action === 'delete') {
    const sure = await confirmDialog('SEMUA data pengukuran & USG-nya ikut terhapus. Tidak bisa dibatalkan.', { title: `Hapus ${childLabel(child)}?`, confirmText: 'Hapus permanen', danger: true });
    if (!sure) return;
    const { error } = await db.from('children').delete().eq('id', child.id);
    if (error) {
      await alertDialog(error.message, { title: 'Gagal menghapus', error: true });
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

  const [{ data: usgRows }, memberRes, inviteRes] = await Promise.all([
    db.from('measurements').select('child_id'),
    db.from('child_members').select('*').order('created_at'),
    db.from('child_invites').select('*').order('created_at'),
  ]);
  usgCounts = {};
  (usgRows || []).forEach((r) => {
    if (r.child_id) usgCounts[r.child_id] = (usgCounts[r.child_id] || 0) + 1;
  });

  sharingAvailable = !memberRes.error;
  const group = (rows) =>
    (rows || []).reduce((acc, r) => ((acc[r.child_id] ||= []).push(r), acc), {});
  membersByChild = group(memberRes.data);
  invitesByChild = group(inviteRes.data);

  const active = pickActiveChild(children);
  renderNav('profile', session.user.email, { children, activeChild: active });
  renderList();
}

requireAuth().then(async (s) => {
  if (!s) return;
  session = s;
  await refresh();

  list.addEventListener('click', handleListClick);
  list.addEventListener('change', handleNotifyChange);
  addButton.addEventListener('click', () => openForm('add'));
  cancelButton.addEventListener('click', closeForm);
  pregnancyHint.addEventListener('click', (e) => {
    const button = e.target.closest('[data-birth-from]');
    const target = button && children.find((c) => c.id === button.dataset.birthFrom);
    if (target) openForm('birth', target);
  });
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
