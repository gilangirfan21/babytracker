// Push handlers, loaded into the generated Workbox service worker via
// `workbox.importScripts` in vite.config.js. Plain script, no bundling.
//
// Payload from the send-push Edge Function: { title, body, url, tag, action? }.
// `url` is relative to the app scope (e.g. "menyusu.html?child=...").
// Reminders carry `action` = { url, token, kind, target_ml, slot_id }: the
// notification then gets two buttons. "done" logs the slot straight from the
// notification (POST to the Edge Function with the signed token, no app
// needed); "edit" opens the app with that slot's log form open.
//
// Opening the installed app, not a browser tab: the service worker can't tell
// an app window from a browser tab, so pages running as the installed app
// (display-mode: standalone) announce themselves with a postMessage
// (see js/nav.js). Their client ids are kept in Cache Storage, because the
// service worker is often asleep, with no memory, when a notification is tapped.

const META_CACHE = 'bt-meta';
const META_KEY = 'app-clients.json';

async function readMeta() {
  try {
    const cache = await caches.open(META_CACHE);
    const res = await cache.match(META_KEY);
    return res ? await res.json() : { installed: false, clients: [] };
  } catch {
    return { installed: false, clients: [] };
  }
}

async function writeMeta(meta) {
  const cache = await caches.open(META_CACHE);
  await cache.put(META_KEY, new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }));
}

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'app-window' || !event.source?.id) return;
  event.waitUntil(
    (async () => {
      const meta = await readMeta();
      const clients = [event.source.id, ...meta.clients.filter((id) => id !== event.source.id)].slice(0, 20);
      await writeMeta({ installed: true, clients });
    })()
  );
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }

  const title = data.title || 'BabyTracker';
  const action = data.action && data.action.token ? data.action : null;
  const target = Number(action && action.target_ml) || 0;
  // A bottle without a planned amount can't be logged blind: only "fill in".
  const canQuickLog = action && (action.kind === 'dbf' || target > 0);
  const actions = action
    ? [
        canQuickLog && { action: 'done', title: action.kind === 'dbf' ? '✓ Sudah DBF' : `✓ Habis ${target} cc` },
        { action: 'edit', title: action.kind === 'dbf' ? '✏️ Catat lain' : '✏️ Isi cc lain' },
      ].filter(Boolean)
    : [];
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || '',
      actions,
      // Keep a reminder up until it's answered (Android/desktop Chrome).
      requireInteraction: Boolean(action),
      tag: data.tag,
      // Same tag (e.g. a repeat reminder for the same slot) replaces the old
      // notification but should still buzz.
      renotify: Boolean(data.tag),
      icon: 'assets/pwa-192x192.png',
      badge: 'assets/pwa-64x64.png',
      vibrate: [200, 100, 200],
      data: { url: data.url || './', action },
    })
  );
});

// Where a tapped notification should land. client.navigate() can quietly fail
// on Android, and the OS may launch the installed app at its start page, so
// the page itself does the navigating: it is told by message if it's already
// open, and reads this note when it loads (js/nav.js).
const PENDING_KEY = 'pending-nav.json';
async function rememberTarget(target) {
  try {
    const cache = await caches.open(META_CACHE);
    await cache.put(PENDING_KEY, new Response(JSON.stringify({ url: target, at: Date.now() }), { headers: { 'Content-Type': 'application/json' } }));
  } catch {
    /* best effort */
  }
}

async function focusAt(client, target) {
  await rememberTarget(target);
  let focused = client;
  try {
    focused = (await client.focus()) || client;
  } catch {
    /* not allowed: the message below still moves the page */
  }
  focused.postMessage({ type: 'navigate', url: target });
  return focused;
}

async function openAt(target) {
  await rememberTarget(target);
  return self.clients.openWindow(target);
}

// Tell open pages to reload their data (js/menyusu.js listens).
async function broadcast(message) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  windows.forEach((c) => c.postMessage(message));
}

function quietNotice(title, body, data, tag) {
  return self.registration.showNotification(title, {
    body,
    tag,
    silent: true,
    icon: 'assets/pwa-192x192.png',
    badge: 'assets/pwa-64x64.png',
    data,
  });
}

// "✓ Habis 120 cc": log it without opening anything.
async function logFromNotification(notification) {
  const { action, url } = notification.data || {};
  const tag = notification.tag || 'feeding-done';
  let result = null;
  try {
    const res = await fetch(action.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'done', token: action.token }),
    });
    result = await res.json().catch(() => null);
  } catch {
    result = null;
  }

  const status = result && result.status;
  if (status === 'logged' || status === 'already') {
    const time = String(result.slot_time || '').slice(0, 5);
    const what = result.kind === 'dbf' ? 'DBF' : `Botol ${Number(result.amount_ml)} cc`;
    await broadcast({ type: 'feeding-logged', slot_id: action.slot_id });
    return quietNotice(
      status === 'logged' ? '✓ Tercatat' : '✓ Sudah tercatat',
      `${result.child_name ? result.child_name + ' · ' : ''}Jam ${time} · ${what}`,
      { url },
      tag
    );
  }
  // Failed (offline, expired, removed slot...): leave a way to do it by hand.
  const reason = status === 'invalid_token'
    ? 'Notifikasi ini sudah kedaluwarsa.'
    : status === 'missing'
      ? 'Jadwal ini sudah tidak ada.'
      : status === 'needs_amount'
        ? 'Jadwal ini belum punya target cc.'
        : 'Belum bisa mencatat dari notifikasi.';
  return quietNotice('Gagal mencatat', `${reason} Ketuk untuk buka aplikasi.`, { url }, tag);
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};

  if (event.action === 'done' && data.action) {
    event.waitUntil(logFromNotification(event.notification));
    return;
  }

  let path = data.url || './';
  // Tapping the reminder itself, or "Isi cc lain": open that slot's log form.
  // Reminder tags are "feeding-<slot id>", which also covers older payloads.
  const tag = event.notification.tag || '';
  const slotId = (data.action && data.action.slot_id) || (tag.startsWith('feeding-') ? tag.slice('feeding-'.length) : '');
  if (slotId) {
    path += (path.includes('?') ? '&' : '?') + 'slot=' + encodeURIComponent(slotId);
  }
  const target = new URL(path, self.registration.scope).href;

  event.waitUntil(
    (async () => {
      const [meta, windows] = await Promise.all([
        readMeta(),
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }),
      ]);
      const inScope = windows.filter((c) => c.url.startsWith(self.registration.scope));

      // 1. An open window of the installed app.
      const appWindow = inScope.find((c) => meta.clients.includes(c.id));
      if (appWindow) return focusAt(appWindow, target);

      // 2. The app is installed but not open: openWindow with an in-scope URL
      //    is handed to the installed app by the OS (Chrome/Android WebAPK,
      //    iOS home-screen apps). Don't hijack a browser tab instead.
      if (meta.installed) return openAt(target);

      // 3. Plain website use: reuse an open tab, else open one.
      if (inScope[0]) return focusAt(inScope[0], target);
      return openAt(target);
    })()
  );
});
