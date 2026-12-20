// Push handlers, loaded into the generated Workbox service worker via
// `workbox.importScripts` in vite.config.js. Plain script, no bundling.
//
// Payload from the send-push Edge Function: { title, body, url, tag }.
// `url` is relative to the app scope (e.g. "menyusu.html?child=...").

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

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || './', self.registration.scope).href;

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        if (client.url.startsWith(self.registration.scope)) {
          try {
            await client.navigate(target);
          } catch {
            /* uncontrolled client: focusing is still better than a new window */
          }
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    })()
  );
});
