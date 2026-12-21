/*
 * The service worker, which exists so notifications can arrive.
 *
 * It deliberately does not cache anything. A stale cache on a live scoring app
 * is worse than a slow load, and the only reason this file exists is that a
 * push message has to be delivered to something.
 */

/* A new worker takes over straight away rather than waiting for every tab to
   close, so a fix to this file is not stuck behind an app somebody never quits. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (error) {
    payload = {};
  }

  const title = payload.title || 'Fantasy Contests';
  const options = {
    body: payload.body || 'Something happened in one of your contests.',
    icon: payload.icon || 'icon-192.png',
    badge: 'icon-192.png',
    // Messages about the same contest replace each other rather than stacking
    // up, so three invitations do not become three rows on the lock screen.
    tag: payload.tag || 'fantasycontests',
    renotify: true,
    data: { url: payload.url || '.' },
  };
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(title, options);
      // The number on the Home Screen icon: how many notifications are still
      // waiting. Counted rather than incremented, so dismissing one and getting
      // another never leaves the badge drifting from what is actually there.
      if (self.navigator && 'setAppBadge' in self.navigator) {
        try {
          const waiting = await self.registration.getNotifications();
          await self.navigator.setAppBadge(Math.max(1, waiting.length));
        } catch (error) {
          /* badges are a nicety; never lose the notification over one */
        }
      }
      // An app that is already open should not need the notification tapped to
      // know something arrived, so tell any live tab as well.
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) client.postMessage({ type: 'push', payload });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || '.';
  event.waitUntil(
    (async () => {
      const url = new URL(target, self.registration.scope).href;
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      // Reuse a window that is already open rather than piling up copies. The
      // app moves itself there: a Home Screen app on an iPhone does not reliably
      // follow a navigation pushed from here, but it always gets the message.
      for (const client of windows) {
        if (client.url.startsWith(self.registration.scope) && 'focus' in client) {
          client.postMessage({ type: 'open', url });
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    })(),
  );
});
