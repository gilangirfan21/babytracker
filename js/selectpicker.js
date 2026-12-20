// Themed dropdown for every single-choice <select>, matching the date/time
// pickers (same --dp-* colours in css/app.css).
//
// The native <select> stays in the DOM as the source of truth (value, change
// events, form submit/reset), visually hidden. A button showing the selected
// label sits in front of it and opens one shared popover list.
//
// Kept in sync with code that touches the select directly:
//   - select.value / select.selectedIndex = ...   (patched setters)
//   - options rebuilt via innerHTML / appendChild (MutationObserver)
//   - disabled / class changes                    (MutationObserver)
//   - form.reset()                                (reset listener)
//
// Imported once from nav.js; selects added later are upgraded automatically.

const CHEVRON =
  '<svg class="sp-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const CHECK =
  '<svg class="sp-check" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

// Patch the setters once on the prototype; upgraded selects carry a _spSync
// hook that refreshes their trigger. (Per-instance defineProperty isn't
// reliable on host objects.)
const SYNC = Symbol('spSync');
const proto = HTMLSelectElement.prototype;
for (const prop of ['value', 'selectedIndex']) {
  const native = Object.getOwnPropertyDescriptor(proto, prop);
  Object.defineProperty(proto, prop, {
    configurable: true,
    enumerable: native.enumerable,
    get() {
      return native.get.call(this);
    },
    set(v) {
      native.set.call(this, v);
      this[SYNC]?.();
    },
  });
}

let pop = null;
let current = null; // { select, trigger }

const escapeHtml = (text) => {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
};

// ---------------------------------------------------------------------------
// Popover

function buildPopover() {
  pop = document.createElement('div');
  pop.className = 'sp-pop';
  pop.setAttribute('role', 'listbox');
  pop.hidden = true;
  document.body.appendChild(pop);

  pop.addEventListener('click', (event) => {
    const item = event.target.closest('[data-i]');
    if (!item || item.disabled || !current) return;
    choose(Number(item.dataset.i));
  });
  pop.addEventListener('keydown', (event) => {
    const items = [...pop.querySelectorAll('.sp-item:not(:disabled)')];
    const at = items.indexOf(document.activeElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = event.key === 'ArrowDown' ? Math.min(items.length - 1, at + 1) : Math.max(0, at - 1);
      items[next]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      (event.key === 'Home' ? items[0] : items[items.length - 1])?.focus();
    } else if (event.key === 'Tab') {
      close(false);
    }
  });
}

function choose(index) {
  const { select, trigger } = current;
  const changed = select.selectedIndex !== index;
  select.selectedIndex = index;
  if (changed) {
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }
  close(false);
  trigger.focus({ preventScroll: true });
}

function position() {
  if (!current || pop.hidden) return;
  const rect = current.trigger.getBoundingClientRect();
  pop.style.minWidth = `${Math.max(rect.width, 160)}px`;
  pop.style.maxHeight = '';
  const spaceBelow = window.innerHeight - rect.bottom - 12;
  const spaceAbove = rect.top - 12;
  const natural = Math.min(pop.scrollHeight, 288);
  const below = spaceBelow >= natural || spaceBelow >= spaceAbove;
  const room = Math.max(120, below ? spaceBelow : spaceAbove);
  pop.style.maxHeight = `${Math.min(288, room)}px`;
  const height = pop.offsetHeight;
  const width = pop.offsetWidth;
  pop.style.left = `${Math.min(Math.max(8, rect.left), window.innerWidth - width - 8)}px`;
  pop.style.top = `${below ? rect.bottom + 6 : rect.top - height - 6}px`;
}

function open(select, trigger) {
  if (select.disabled) return;
  if (!pop) buildPopover();
  if (current && current.select !== select) close(false);
  current = { select, trigger };

  pop.setAttribute('aria-label', select.getAttribute('aria-label') || 'Pilih');
  pop.innerHTML = [...select.options]
    .map((opt, i) => {
      const selected = i === select.selectedIndex;
      return `
        <button type="button" role="option" class="sp-item${selected ? ' is-selected' : ''}" data-i="${i}"
          aria-selected="${selected}" ${opt.disabled ? 'disabled' : ''}>
          <span class="sp-item-label">${escapeHtml(opt.textContent)}</span>${selected ? CHECK : ''}
        </button>`;
    })
    .join('');

  pop.hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
  position();
  const selected = pop.querySelector('.is-selected') || pop.querySelector('.sp-item:not(:disabled)');
  if (selected) {
    pop.scrollTop = selected.offsetTop - pop.clientHeight / 2 + selected.offsetHeight / 2;
    selected.focus({ preventScroll: true });
  }
}

function close(refocus) {
  if (!pop || pop.hidden) return;
  pop.hidden = true;
  if (current) {
    current.trigger.setAttribute('aria-expanded', 'false');
    if (refocus) current.trigger.focus({ preventScroll: true });
  }
  current = null;
}

document.addEventListener('mousedown', (event) => {
  if (!pop || pop.hidden) return;
  if (pop.contains(event.target) || current?.trigger.contains(event.target)) return;
  close(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && pop && !pop.hidden) close(true);
});
window.addEventListener('resize', () => close(false));
window.addEventListener('scroll', (event) => {
  if (pop && !pop.hidden && !pop.contains(event.target)) position();
}, true);

// ---------------------------------------------------------------------------
// Upgrading selects

function upgrade(select) {
  if (select.dataset.sp || select.multiple || select.size > 1) return;
  select.dataset.sp = '1';

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  if (select.getAttribute('aria-label')) trigger.setAttribute('aria-label', select.getAttribute('aria-label'));
  trigger.innerHTML = `<span class="sp-label"></span>${CHEVRON}`;

  const sync = () => {
    // The select's own classes (input look, width, pill...) style the trigger.
    trigger.className = `${select.className.replace(/\bsp-native\b/g, '').trim()} sp-trigger`;
    trigger.disabled = select.disabled;
    const opt = select.options[select.selectedIndex];
    const label = trigger.querySelector('.sp-label');
    label.textContent = opt ? opt.textContent : '';
    label.classList.toggle('sp-placeholder', !opt || opt.value === '');
    if (current?.select === select && !pop.hidden) open(select, trigger);
  };

  // Before the select, so a wrapping <label> activates the trigger.
  select.parentNode.insertBefore(trigger, select);
  select.classList.add('sp-native');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');

  select[SYNC] = sync;

  select.addEventListener('change', sync);
  select.form?.addEventListener('reset', () => setTimeout(sync));
  new MutationObserver(sync).observe(select, {
    attributes: true,
    attributeFilter: ['disabled', 'class'],
    childList: true,
    subtree: true,
    characterData: true,
  });

  trigger.addEventListener('click', () => {
    if (current?.select === select && !pop.hidden) close(true);
    else open(select, trigger);
  });
  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      open(select, trigger);
    }
  });

  sync();
}

export function initSelectPickers(root = document) {
  root.querySelectorAll('select').forEach(upgrade);
}

initSelectPickers();
new MutationObserver((mutations) => {
  for (const m of mutations) {
    m.addedNodes.forEach((node) => {
      if (node.nodeType !== 1 || node.closest?.('.sp-pop')) return;
      if (node.tagName === 'SELECT') upgrade(node);
      else if (node.querySelectorAll) initSelectPickers(node);
    });
  }
}).observe(document.documentElement, { childList: true, subtree: true });
