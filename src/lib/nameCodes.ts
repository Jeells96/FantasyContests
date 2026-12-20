import { deleteField, doc, getDoc, onSnapshot, setDoc, type Unsubscribe } from 'firebase/firestore';
import { db } from './firebase';
import { OWNER_KEY } from './owner';
import { notifyPeople } from './push/notify';

/**
 * Changing the name on a device needs a code from the owner.
 *
 * A name is a person here — it decides whose contests and entries a device
 * sees — so swapping it is not something to leave one tap away. Asking sends
 * the owner a six-digit code (by notification, and listed in the admin screen
 * in case that is slow), and the person types it in to go ahead.
 *
 * One code per person, good for an hour and spent on use. Like everything in
 * this database it is readable by someone determined enough to go looking; it
 * keeps a name from being changed casually, not from a determined attacker.
 */
const CONFIG = 'config';
const CODES_DOC = 'name-codes';
const LIFETIME_MS = 60 * 60 * 1000;

export interface NameCode {
  key: string;
  displayName: string;
  code: string;
  requestedAt: string;
  expiresAt: string;
}

function sixDigits(): string {
  const value = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return String(value).padStart(6, '0');
}

export async function requestNameCode(key: string, displayName: string): Promise<boolean> {
  if (!key) return false;
  const now = Date.now();
  const entry: NameCode = {
    key,
    displayName,
    code: sixDigits(),
    requestedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + LIFETIME_MS).toISOString(),
  };
  try {
    await setDoc(doc(db, CONFIG, CODES_DOC), { codes: { [key]: entry } }, { merge: true });
    await notifyPeople(
      [OWNER_KEY],
      {
        title: 'Name change request',
        body: `${displayName} wants to change their name. Code: ${entry.code} (good for 1 hour)`,
        url: 'admin',
        tag: `name-code-${key}`,
      },
      { kind: 'admin' },
    );
    return true;
  } catch {
    return false;
  }
}

/** True when the code is right and still good; it is used up either way it matches. */
export async function redeemNameCode(key: string, code: string): Promise<boolean> {
  const snapshot = await getDoc(doc(db, CONFIG, CODES_DOC));
  const entry = (snapshot.data()?.codes ?? {})[key] as NameCode | undefined;
  if (!entry || entry.code !== code.trim()) return false;
  await setDoc(doc(db, CONFIG, CODES_DOC), { codes: { [key]: deleteField() } }, { merge: true });
  return Date.parse(entry.expiresAt) > Date.now();
}

/** Outstanding requests, for the admin screen. */
export function listenNameCodes(onChange: (codes: NameCode[]) => void): Unsubscribe {
  return onSnapshot(
    doc(db, CONFIG, CODES_DOC),
    (snapshot) => {
      const all = Object.values((snapshot.data()?.codes ?? {}) as Record<string, NameCode | null>).filter(
        (entry): entry is NameCode => Boolean(entry) && Date.parse(entry!.expiresAt) > Date.now(),
      );
      onChange(all.sort((a, b) => b.requestedAt.localeCompare(a.requestedAt)));
    },
    () => onChange([]),
  );
}
