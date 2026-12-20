// Push handlers, loaded into the generated Workbox service worker via
// `workbox.importScripts` in vite.config.js. Plain script, no bundling.
//
// Payload from the send-push Edge Function: { title, body, url, tag }.
// `url` is relative to the app scope (e.g. "menyusu.html?child=...").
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
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || '',
      tag: data.tag,
      // Same tag (e.g. a repeat reminder for the same slot) replaces the old
      // notification but should still buzz.
      renotify: Boolean(data.tag),
      icon: 'assets/pwa-192x192.png',
      badge: 'assets/pwa-64x64.png',
      vibrate: [200, 100, 200],
      data: { url: data.url || './' },
    })
  );
});

async function focusAt(client, target) {
  try {
    await client.navigate(target);
  } catch {
    /* uncontrolled client: focusing it is still the best we can do */
  }
  return client.focus();
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || './', self.registration.scope).href;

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
      if (meta.installed) return self.clients.openWindow(target);

      // 3. Plain website use: reuse an open tab, else open one.
      if (inScope[0]) return focusAt(inScope[0], target);
      return self.clients.openWindow(target);
    })()
  );
});
