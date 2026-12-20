/**
 * Clearing the Home Screen badge once the app is actually looked at.
 *
 * The service worker raises the number when a notification arrives; opening
 * the app is what "seen" means, so it goes back to zero then — along with the
 * notifications it was counting, so the next one starts the count afresh.
 */
export function clearBadgeWhenSeen(): void {
  if (typeof window === 'undefined') return;
  const clear = () => {
    if (document.visibilityState !== 'visible') return;
    const nav = navigator as Navigator & { clearAppBadge?: () => Promise<void> };
    nav.clearAppBadge?.().catch(() => undefined);
    void navigator.serviceWorker?.getRegistration().then(async (registration) => {
      const shown = (await registration?.getNotifications()) ?? [];
      for (const notification of shown) notification.close();
    });
  };
  clear();
  document.addEventListener('visibilitychange', clear);
}
