/**
 * Opening the app tidies away the notifications sitting on the Lock Screen —
 * they are all in Profile now. The badge itself is not cleared here: it shows
 * how many are unread in the app, and App sets it from that.
 */
export function clearBadgeWhenSeen(): void {
  if (typeof window === 'undefined') return;
  const clear = () => {
    if (document.visibilityState !== 'visible') return;
    void navigator.serviceWorker?.getRegistration().then(async (registration) => {
      const shown = (await registration?.getNotifications()) ?? [];
      for (const notification of shown) notification.close();
    });
  };
  clear();
  document.addEventListener('visibilitychange', clear);
}
