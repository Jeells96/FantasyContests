/**
 * Whether the site is running as an installed app, and the install offer.
 *
 * The site only runs from the Home Screen: that is what makes notifications
 * possible on an iPhone and keeps everyone in the same full-screen app. This
 * module answers "are we installed?" and holds Android's install offer.
 *
 * Android's browser offers installation once, early, through an event that
 * must be caught before the page has finished starting — so this module is
 * imported first thing in main.tsx. iPhones have no such offer; they install
 * through the Share menu, and the install screen says how.
 */

export type Platform = 'ios' | 'android' | 'other';

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let offer: InstallPromptEvent | null = null;
let justInstalled = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    // Keep the browser's own banner from appearing; the install screen has a button.
    event.preventDefault();
    offer = event as InstallPromptEvent;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    offer = null;
    justInstalled = true;
    emit();
  });
}

export function onInstallChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True when opened from the Home Screen icon rather than in a browser tab. */
export function isInstalled(): boolean {
  if (typeof window === 'undefined') return false;
  const ios = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return (
    ios ||
    ['standalone', 'fullscreen', 'minimal-ui'].some((mode) => window.matchMedia(`(display-mode: ${mode})`).matches)
  );
}

export function platform(): Platform {
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac; a touch screen is what gives it away.
  if (/iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'other';
}

export function canOfferInstall(): boolean {
  return offer !== null;
}

export function wasJustInstalled(): boolean {
  return justInstalled;
}

/** Show Android's install dialog. True if they accepted. */
export async function offerInstall(): Promise<boolean> {
  if (!offer) return false;
  const pending = offer;
  offer = null;
  await pending.prompt();
  const { outcome } = await pending.userChoice;
  emit();
  return outcome === 'accepted';
}

/* ------------------------------------------------ a link that needs installing -- */

const PENDING_KEY = 'fantasycontests.pendingPath.v1';

/**
 * Remember where a link was taking someone, so the app can go there once it is
 * opened. On Android the installed app shares the browser's storage, so this
 * carries across. An iPhone's Home Screen app has storage of its own, so there
 * the install screen shows the contest code to type in instead.
 */
export function rememberPendingPath(path: string): void {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ path, at: Date.now() }));
  } catch {
    // Nothing to carry over; the code is on screen anyway.
  }
}

export function takePendingPath(): string | null {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    localStorage.removeItem(PENDING_KEY);
    if (!raw) return null;
    const { path, at } = JSON.parse(raw) as { path: string; at: number };
    // A day is plenty; an old link is more likely to confuse than help.
    return Date.now() - at < 24 * 60 * 60 * 1000 && path.startsWith('/') ? path : null;
  } catch {
    return null;
  }
}

/**
 * Safari's major version on an iPhone (26 on iOS 26), or 0 when unknown.
 *
 * iOS 26 froze the system version in the browser's ID at 18, but the Safari
 * version still moves, and that is what decides where the Share button is.
 */
export function safariVersion(): number {
  const match = /Version\/(\d+)/.exec(navigator.userAgent);
  return match ? Number(match[1]) : 0;
}
