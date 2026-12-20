// Themed time picker for every <input type="time">, matching the date picker
// (same --dp-* colours in css/app.css).
//
// Each time input becomes a read-only text input that still holds "HH:MM" in
// `.value`, so form code reads and sets it exactly as before. Clicking it
// opens one shared popover: an hour column (00–23) and a minute column
// (00–59), plus "Sekarang" and "Selesai". On narrow screens the popover is a
// bottom sheet. Picking a value fires `input` + `change` on the field.
//
// Imported once from nav.js; a MutationObserver upgrades time inputs that are
// added later (e.g. schedule rows rendered from JS).

const ICON_CLOCK =
  '<svg class="dp-icon tp-icon" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';

const pad = (n) => String(n).padStart(2, '0');
const isSheet = () => window.matchMedia('(max-width: 639px)').matches;

let pop = null;
let backdrop = null;
let current = null; // the input being edited
let hour = 0;
let minute = 0;

// ---------------------------------------------------------------------------
// Popover

function column(kind, count) {
  const items = Array.from(
    { length: count },
    (_, i) => `<button type="button" class="tp-item" data-${kind}="${i}">${pad(i)}</button>`
  ).join('');
  return `<div class="tp-list" data-list="${kind}" role="listbox" aria-label="${kind === 'h' ? 'Jam' : 'Menit'}">${items}</div>`;
}

function buildPopover() {
  backdrop = document.createElement('div');
  backdrop.className = 'tp-backdrop';
  backdrop.hidden = true;

  pop = document.createElement('div');
  pop.className = 'tp-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Pilih jam');
  pop.hidden = true;
  pop.innerHTML = `
    <div class="tp-display"><span data-show="h">00</span><span class="tp-colon">:</span><span data-show="m">00</span></div>
    <div class="tp-cols">
      <div class="tp-col"><p class="tp-label">Jam</p>${column('h', 24)}</div>
      <div class="tp-col"><p class="tp-label">Menit</p>${column('m', 60)}</div>
    </div>
    <div class="tp-footer">
      <button type="button" class="tp-now">Sekarang</button>
      <button type="button" class="tp-done">Selesai</button>
    </div>`;

  document.body.append(backdrop, pop);

  pop.addEventListener('click', (event) => {
    const h = event.target.closest('[data-h]');
    const m = event.target.closest('[data-m]');
    if (h) setTime(Number(h.dataset.h), minute);
    if (m) setTime(hour, Number(m.dataset.m));
    if (event.target.closest('.tp-now')) {
      const now = new Date();
      setTime(now.getHours(), now.getMinutes(), true);
    }
    if (event.target.closest('.tp-done')) close(true);
  });
  backdrop.addEventListener('click', () => close(false));
}

function scrollToSelected(smooth) {
  pop.querySelectorAll('.tp-list').forEach((list) => {
    const item = list.querySelector('.is-selected');
    if (!item) return;
    const top = item.offsetTop - list.clientHeight / 2 + item.offsetHeight / 2;
    list.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
  });
}

function renderSelection() {
  pop.querySelector('[data-show="h"]').textContent = pad(hour);
  pop.querySelector('[data-show="m"]').textContent = pad(minute);
  pop.querySelectorAll('[data-h]').forEach((b) => {
    const on = Number(b.dataset.h) === hour;
    b.classList.toggle('is-selected', on);
    b.setAttribute('aria-selected', String(on));
  });
  pop.querySelectorAll('[data-m]').forEach((b) => {
    const on = Number(b.dataset.m) === minute;
    b.classList.toggle('is-selected', on);
    b.setAttribute('aria-selected', String(on));
  });
}

function setTime(h, m, scroll = false) {
  hour = h;
  minute = m;
  renderSelection();
  if (scroll) scrollToSelected(true);
  if (!current) return;
  const value = `${pad(h)}:${pad(m)}`;
  if (current.value !== value) {
    current.value = value;
    current.dispatchEvent(new Event('input', { bubbles: true }));
    current.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

function position() {
  if (!current || pop.hidden) return;
  if (isSheet()) {
    pop.style.left = pop.style.top = '';
    return;
  }
  const rect = current.getBoundingClientRect();
  const width = pop.offsetWidth;
  const height = pop.offsetHeight;
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
  const below = rect.bottom + 6;
  const top = below + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 6) : below;
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function open(input) {
  if (input.disabled) return;
  if (!pop) buildPopover();
  if (current && current !== input) close(false);
  current = input;

  const [h, m] = (input.value || '').split(':').map(Number);
  if (Number.isInteger(h) && Number.isInteger(m)) {
    hour = h;
    minute = m;
  } else {
    const now = new Date();
    hour = now.getHours();
    minute = now.getMinutes();
  }

  renderSelection();
  pop.hidden = false;
  backdrop.hidden = !isSheet();
  pop.classList.toggle('is-sheet', isSheet());
  input.setAttribute('aria-expanded', 'true');
  position();
  scrollToSelected(false);
  pop.querySelector('.tp-list[data-list="h"] .is-selected')?.focus({ preventScroll: true });
}

function close(commit) {
  if (!pop || pop.hidden) return;
  // "Selesai" on an empty field means "the time shown".
  if (commit && current && !current.value) setTime(hour, minute);
  pop.hidden = true;
  backdrop.hidden = true;
  if (current) {
    current.setAttribute('aria-expanded', 'false');
    if (commit) current.focus({ preventScroll: true });
  }
  current = null;
}

document.addEventListener('mousedown', (event) => {
  if (!pop || pop.hidden) return;
  if (pop.contains(event.target) || event.target === current) return;
  if (backdrop.contains(event.target)) return;
  close(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && pop && !pop.hidden) close(false);
});
window.addEventListener('resize', position);
window.addEventListener('scroll', position, true);

// ---------------------------------------------------------------------------
// Upgrading inputs

function upgrade(input) {
  if (input.dataset.tp) return;
  input.dataset.tp = '1';
  const value = input.value;
  input.type = 'text';
  input.value = value;
  input.readOnly = true;
  input.inputMode = 'none';
  input.autocomplete = 'off';
  input.placeholder = input.placeholder || '--:--';
  input.classList.add('tp-input');
  input.setAttribute('aria-haspopup', 'dialog');
  input.setAttribute('aria-expanded', 'false');

  const wrap = document.createElement('div');
  wrap.className = 'dp-wrap tp-wrap';
  // The calendar icon offset assumes the input's mt-2; rows without it sit flush.
  if (!input.classList.contains('mt-2') && !input.hasAttribute('data-input')) wrap.classList.add('tp-flush');
  // Width limits on the input belong on the wrapper once it's wrapped.
  [...input.classList].filter((c) => c.startsWith('max-w-')).forEach((c) => wrap.classList.add(c));
  input.parentNode.insertBefore(wrap, input);
  wrap.appendChild(input);
  wrap.insertAdjacentHTML('beforeend', ICON_CLOCK);

  input.addEventListener('click', () => open(input));
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
      event.preventDefault();
      open(input);
    }
  });
}

export function initTimePickers(root = document) {
  root.querySelectorAll('input[type="time"]').forEach(upgrade);
}

initTimePickers();
new MutationObserver((mutations) => {
  for (const m of mutations) {
    m.addedNodes.forEach((node) => {
      if (node.nodeType !== 1) return;
      if (node.matches?.('input[type="time"]')) upgrade(node);
      else if (node.querySelectorAll) initTimePickers(node);
    });
  }
}).observe(document.documentElement, { childList: true, subtree: true });
