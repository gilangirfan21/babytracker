import '../css/app.css';
// Themed replacements for every <input type="time"> and <select>, app-wide.
import './timepicker.js';
import './selectpicker.js';
import { signOut } from './db.js';
import { setActiveChild, childLabel } from './children.js';

// Menu follows the active child: USG pages during pregnancy, growth pages once born.
// The bar itself only shows the logo, one primary action and the menu button;
// everything else lives in the menu.
const svg = (paths) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
const ICON_HOME = svg('<path d="m3 10 9-7 9 7v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M9 22V12h6v10"/>');
const ICON_RULER = svg('<path d="M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.41 2.41 0 0 1 0-3.4l2.6-2.6a2.41 2.41 0 0 1 3.4 0Z"/><path d="m14.5 12.5 2-2"/><path d="m11.5 9.5 2-2"/><path d="m8.5 6.5 2-2"/><path d="m17.5 15.5 2-2"/>');
const ICON_CHART = svg('<path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/>');
const ICON_USER = svg('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>');
const ICON_BOTTLE = svg('<path d="M10 2h4"/><path d="M9 6h6"/><path d="M10 2v4"/><path d="M14 2v4"/><path d="M8 10a2 2 0 0 1 1-1.73L10 7.5V6h4v1.5l1 .77A2 2 0 0 1 16 10v10a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2Z"/><path d="M8 14h8"/>');
const ICON_CHECK = svg('<path d="M20 6 9 17l-5-5"/>');
const ICON_DROP = svg('<path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/>');
const ICON_BABY = svg('<circle cx="12" cy="12" r="9"/><path d="M9 10h.01"/><path d="M15 10h.01"/><path d="M9.5 15a3.5 3.5 0 0 0 5 0"/>');

// Menu follows the active child: USG pages during pregnancy, growth pages once born.
function navLinks(activeChild) {
  const born = activeChild && activeChild.status === 'born';
  return [
    { key: 'index', href: 'index.html', label: 'Home', icon: ICON_HOME },
    born
      ? { key: 'pertumbuhan', href: 'pertumbuhan.html', label: 'Pertumbuhan', icon: ICON_RULER }
      : { key: 'tracker', href: 'tracker.html', label: 'USG Tracker', icon: ICON_RULER },
    born && { key: 'menyusu', href: 'menyusu.html', label: 'Minum', icon: ICON_BOTTLE },
    born && { key: 'pumping', href: 'pumping.html', label: 'Pumping', icon: ICON_DROP },
    born
      ? { key: 'grafik-anak', href: 'grafik-anak.html', label: 'Grafik', icon: ICON_CHART }
      : { key: 'grafik', href: 'grafik.html', label: 'Grafik', icon: ICON_CHART },
    { key: 'profile', href: 'profile.html', label: 'Profil', icon: ICON_USER },
  ].filter(Boolean);
}

// Links that stay on the bar: Minum + Pumping once born, USG during pregnancy.
function primaryActions(activeChild) {
  if (!activeChild) return [];
  return activeChild.status === 'born'
    ? [
        { key: 'menyusu', href: 'menyusu.html', label: 'Minum', icon: ICON_BOTTLE },
        { key: 'pumping', href: 'pumping.html', label: 'Pumping', icon: ICON_DROP },
      ]
    : [{ key: 'tracker', href: 'tracker.html', label: 'USG', icon: ICON_RULER }];
}

function childItems(children, activeChild) {
  if (!children || children.length < 2) return '';
  const items = children
    .map((c) => {
      const isActive = activeChild && c.id === activeChild.id;
      return `<button type="button" role="menuitemradio" aria-checked="${isActive}" data-child-id="${c.id}"
        class="nav-menu-item ${isActive ? 'is-active' : ''}">${ICON_BABY}<span class="min-w-0 flex-1 truncate">${escapeHtml(childLabel(c))}</span>${isActive ? ICON_CHECK : ''}</button>`;
    })
    .join('');
  return `<p class="nav-menu-label">Anak</p>${items}<div class="nav-menu-sep"></div>`;
}

const ICON_SUN = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>';
const ICON_MOON = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';
const ICON_EXTERNAL_LINK = '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>';
const ICON_LOGOUT = '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg>';

export function themeIcon(isDark) {
  return isDark ? ICON_SUN : ICON_MOON;
}

export function applyStoredTheme() {
  const stored = localStorage.getItem('theme');
  const dark = stored ? stored === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.classList.toggle('dark', dark);
  return dark;
}

export function toggleTheme() {
  const dark = !document.documentElement.classList.contains('dark');
  document.documentElement.classList.toggle('dark', dark);
  localStorage.setItem('theme', dark ? 'dark' : 'light');
  const button = document.getElementById('theme-toggle');
  if (button) button.innerHTML = themeIcon(dark);
}

function setMenuOpen(open) {
  const menu = document.getElementById('account-menu');
  const toggle = document.getElementById('account-toggle');
  if (!menu || !toggle) return;
  menu.classList.toggle('hidden', !open);
  toggle.setAttribute('aria-expanded', String(open));
}

function closeAccountMenu(event) {
  const menu = document.getElementById('account-menu');
  if (!menu || menu.classList.contains('hidden')) return;
  if (event && menu.contains(event.target)) return;
  setMenuOpen(false);
}

function toggleAccountMenu(event) {
  event.stopPropagation();
  const menu = document.getElementById('account-menu');
  if (menu) setMenuOpen(menu.classList.contains('hidden'));
}

const themeLabel = (isDark) => (isDark ? 'Mode terang' : 'Mode gelap');

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

export function renderNav(active, email = '?', { children = [], activeChild = null } = {}) {
  const mount = document.getElementById('app-nav');
  if (!mount) return;

  const isDark = document.documentElement.classList.contains('dark');
  const initial = escapeHtml(email.charAt(0).toUpperCase());
  const safeEmail = escapeHtml(email);

  // Sized to fit logo + two pills + avatar on a 360px phone.
  const primaryHtml = primaryActions(activeChild)
    .map((p) => {
      const isActive = p.key === active;
      return `<a href="${p.href}" ${isActive ? 'aria-current="page"' : ''}
        class="flex items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-2 text-sm font-semibold transition sm:px-4 ${
          isActive
            ? 'bg-orange-500 text-neutral-950'
            : 'border border-orange-500/40 text-orange-500 hover:bg-orange-500 hover:text-neutral-950'
        }"><span class="hidden min-[380px]:inline-flex">${p.icon}</span>${p.label}</a>`;
    })
    .join('');

  const links = navLinks(activeChild)
    .map((link) => {
      const isActive = link.key === active;
      return `<a href="${link.href}" role="menuitem" ${isActive ? 'aria-current="page"' : ''}
        class="nav-menu-item ${isActive ? 'is-active' : ''}">${link.icon}${link.label}</a>`;
    })
    .join('');

  const childName = activeChild ? escapeHtml(childLabel(activeChild)) : '';

  mount.innerHTML = `
    <nav class="mb-12 flex items-center justify-between gap-3 border-b border-neutral-200 pb-5 dark:border-neutral-800">
      <a href="index.html" class="flex min-w-0 items-center gap-2 text-sm font-medium tracking-widest text-neutral-500 transition hover:text-orange-500 dark:text-neutral-400">
        <img src="assets/logo.svg" alt="" class="h-6 w-6 flex-none" />
        <span class="hidden min-[400px]:inline">BABYTRACKER</span>
      </a>
      <div class="flex items-center gap-1.5 sm:gap-2">
        ${primaryHtml}
        <div class="relative">
          <button
            id="account-toggle" type="button" aria-label="Buka menu" aria-haspopup="menu" aria-expanded="false"
            class="flex h-9 w-9 items-center justify-center rounded-full bg-orange-500 text-sm font-semibold text-neutral-950 ring-orange-500/30 transition hover:ring-4"
          >${initial}</button>
          <div id="account-menu" role="menu" class="nav-menu hidden">
            <div class="px-3 pb-2 pt-2">
              ${childName ? `<p class="truncate text-sm font-semibold text-neutral-900 dark:text-neutral-100">${childName}</p>` : ''}
              <p class="truncate text-xs text-neutral-500">${safeEmail}</p>
            </div>
            <div class="nav-menu-sep"></div>
            ${childItems(children, activeChild)}
            ${links}
            <div class="nav-menu-sep"></div>
            <button id="menu-theme" type="button" role="menuitem" class="nav-menu-item">
              <span id="menu-theme-icon" class="flex">${themeIcon(isDark)}</span><span id="menu-theme-label">${themeLabel(isDark)}</span>
            </button>
            <a href="https://gilangirfan21.github.io/superapp/" role="menuitem" class="nav-menu-item">${ICON_EXTERNAL_LINK} SuperApp</a>
            <button id="logout-btn" type="button" role="menuitem" class="nav-menu-item is-danger">${ICON_LOGOUT} Keluar</button>
          </div>
        </div>
      </div>
    </nav>`;

  document.getElementById('account-toggle').addEventListener('click', toggleAccountMenu);
  document.getElementById('logout-btn').addEventListener('click', signOut);
  document.getElementById('menu-theme').addEventListener('click', () => {
    toggleTheme();
    const dark = document.documentElement.classList.contains('dark');
    document.getElementById('menu-theme-icon').innerHTML = themeIcon(dark);
    document.getElementById('menu-theme-label').textContent = themeLabel(dark);
  });
  document.getElementById('account-menu').addEventListener('click', (event) => {
    const item = event.target.closest('[data-child-id]');
    if (!item) return;
    if (activeChild && item.dataset.childId === activeChild.id) return setMenuOpen(false);
    setActiveChild(item.dataset.childId);
    // Pages are mode-specific (USG vs growth), so start over from Home.
    window.location.href = 'index.html';
  });
  document.addEventListener('click', closeAccountMenu);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const menu = document.getElementById('account-menu');
    if (menu && !menu.classList.contains('hidden')) {
      setMenuOpen(false);
      document.getElementById('account-toggle').focus();
    }
  });
}

applyStoredTheme();

// Pick up new deploys promptly. An installed PWA is usually resumed from
// memory rather than reloaded, so it never re-checks the service worker and
// can run an old build for days. Check whenever the app comes to the front,
// and reload once when a new service worker takes over (sw.js uses
// skipWaiting, so that happens right after it installs).
if ('serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // First install isn't an update; nothing on screen is stale.
    if (!hadController || reloading) return;
    reloading = true;
    window.location.reload();
  });

  const checkForUpdate = () =>
    navigator.serviceWorker
      .getRegistration()
      .then((reg) => reg && reg.update())
      .catch(() => {});
  // Tell the service worker this window is the installed app, so tapping a
  // notification opens the app instead of a browser tab (public/push-sw.js).
  const standalone =
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const announceAppWindow = () => {
    if (!standalone) return;
    navigator.serviceWorker.ready
      .then((reg) => reg.active && reg.active.postMessage({ type: 'app-window' }))
      .catch(() => {});
  };

  // A tapped notification says where to go (public/push-sw.js): by message
  // when this page is already open, or by a note in Cache Storage when the
  // app was launched at some other page. The note is used once.
  const PENDING = { cache: 'bt-meta', key: 'pending-nav.json' };
  const clearPending = () =>
    caches.open(PENDING.cache).then((c) => c.delete(PENDING.key)).catch(() => {});
  const goTo = async (url) => {
    await clearPending();
    let target;
    try {
      target = new URL(url, window.location.href);
    } catch {
      return;
    }
    if (target.origin !== window.location.origin) return;
    if (target.href !== window.location.href) window.location.assign(target.href);
  };
  const followPending = async () => {
    try {
      const res = await (await caches.open(PENDING.cache)).match(PENDING.key);
      if (!res) return;
      const { url, at } = await res.json();
      // Only a fresh tap; an old note would hijack a normal app start.
      if (Date.now() - at < 2 * 60 * 1000) await goTo(url);
      else await clearPending();
    } catch {
      /* no note */
    }
  };
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type === 'navigate' && event.data.url) goTo(event.data.url);
  });
  navigator.serviceWorker.startMessages();
  if ('caches' in window) followPending();

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkForUpdate();
      announceAppWindow();
      if ('caches' in window) followPending();
    }
  });
  window.addEventListener('load', () => {
    checkForUpdate();
    announceAppWindow();
  });
}

// Scrolling the page over a focused number field would silently change its value.
document.addEventListener(
  'wheel',
  () => {
    const el = document.activeElement;
    if (el && el.type === 'number') el.blur();
  },
  { passive: true }
);
