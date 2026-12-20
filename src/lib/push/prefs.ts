import { deleteField, doc, onSnapshot, setDoc, type Unsubscribe } from 'firebase/firestore';
import { db } from '../firebase';

/**
 * Who someone wants to hear from.
 *
 * Stored as the exceptions only: everyone is on unless they have been switched
 * off, so a new member of a group is heard from without anyone doing anything.
 * The scheduled sender reads the same document and drops a muted invite there,
 * which is what actually stops it — this file is only the switches.
 */
const CONFIG = 'config';
export const PREFS_DOC = 'notify-prefs';

export interface NotifyPrefs {
  /** senderKey -> true when this person does not want that sender's invites. */
  muted: Record<string, boolean>;
}

export function listenNotifyPrefs(personKey: string, onChange: (prefs: NotifyPrefs) => void): Unsubscribe {
  return onSnapshot(
    doc(db, CONFIG, PREFS_DOC),
    (snapshot) => {
      const all = (snapshot.data()?.prefs ?? {}) as Record<string, Partial<NotifyPrefs>>;
      onChange({ muted: { ...(all[personKey]?.muted ?? {}) } });
    },
    () => onChange({ muted: {} }),
  );
}

export async function setInvitesFrom(personKey: string, senderKey: string, on: boolean): Promise<void> {
  await setDoc(
    doc(db, CONFIG, PREFS_DOC),
    { prefs: { [personKey]: { muted: { [senderKey]: on ? deleteField() : true } } } },
    { merge: true },
  );
}
