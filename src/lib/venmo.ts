import { doc, setDoc } from 'firebase/firestore';
import { db } from './firebase';

/** The group whose contests pay with Venmo unless the creator turns it off. */
export const VENMO_DEFAULT_GROUPS = ['arctic'];

export function venmoByDefault(groupId: string | null | undefined): boolean {
  return Boolean(groupId && VENMO_DEFAULT_GROUPS.includes(groupId));
}

/** What someone types, as Venmo knows it: no @, no spaces, no link. */
export function cleanVenmo(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\/(www\.)?venmo\.com\/(u\/)?/i, '')
    .replace(/^@/, '')
    .replace(/[/?#].*$/, '')
    .replace(/[^A-Za-z0-9_-]/g, '');
}

export async function saveVenmo(personKey: string, username: string): Promise<void> {
  await setDoc(doc(db, 'config', 'people'), { people: { [personKey]: { venmo: cleanVenmo(username) } } }, { merge: true });
}

function query(amount: number, note: string): string {
  return `txn=pay&amount=${encodeURIComponent(amount.toFixed(2))}&note=${encodeURIComponent(note)}`;
}

/** Opens the Venmo app to pay, filled in; Venmo's website if the app isn't there. */
export function venmoLinks(username: string, amount: number, note: string): { app: string; web: string } {
  const user = cleanVenmo(username);
  return {
    app: `venmo://paycharge?recipients=${encodeURIComponent(user)}&${query(amount, note)}`,
    web: `https://venmo.com/${encodeURIComponent(user)}?${query(amount, note)}`,
  };
}

export function openVenmo(username: string, amount: number, note: string): void {
  const { app, web } = venmoLinks(username, amount, note);
  // If the app opens, this page goes to the background and the fallback never runs.
  const fallback = window.setTimeout(() => {
    if (document.visibilityState === 'visible') window.location.href = web;
  }, 1500);
  const cancel = () => {
    if (document.visibilityState === 'hidden') window.clearTimeout(fallback);
  };
  document.addEventListener('visibilitychange', cancel, { once: true });
  window.location.href = app;
}
