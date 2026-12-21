import { doc, onSnapshot, setDoc, type Unsubscribe } from 'firebase/firestore';
import { db } from '../firebase';
import { inboxDocId, readInbox, type InboxItem } from './inboxPlan';

export type { InboxItem };

export interface Inbox {
  items: InboxItem[];
  unread: number;
  /** False until this person's history has been opened in the app once; null while loading. */
  started?: boolean | null;
  /** Every item as stored, for trimming on that first open. */
  raw?: Record<string, InboxItem>;
  /** When they last read it, if ever. */
  lastReadAt?: string;
}

/** This person's notification history, as the sender recorded it. */
export function listenInbox(personKey: string, onChange: (inbox: Inbox) => void): Unsubscribe {
  return onSnapshot(
    doc(db, 'config', inboxDocId(personKey)),
    (snapshot) => {
      const data = snapshot.data() as
        | { items?: Record<string, InboxItem>; lastReadAt?: string; startedAt?: string }
        | undefined;
      onChange({
        ...readInbox(data?.items ?? {}, data?.lastReadAt),
        started: Boolean(data?.startedAt),
        raw: data?.items ?? {},
        lastReadAt: data?.lastReadAt,
      });
    },
    () => onChange({ items: [], unread: 0 }),
  );
}

/** Everything up to now has been seen. */
export async function markInboxRead(personKey: string): Promise<void> {
  await setDoc(doc(db, 'config', inboxDocId(personKey)), { lastReadAt: new Date().toISOString() }, { merge: true });
}

/** How far back a newcomer's history is kept on their first open. */
const FRESH_START_MS = 24 * 60 * 60 * 1000;

/**
 * Someone's first time in the app: drop whatever piled up before they had it,
 * so they are not met with a stack of old invites and reminders that no longer
 * mean anything. The last day is kept. Their contests and invites are all still
 * on the Contests screen; this is only the notification list.
 */
export async function startFresh(
  personKey: string,
  items: Record<string, InboxItem>,
  lastReadAt?: string,
): Promise<void> {
  // Someone who has read their list before is not new: just note the start.
  if (lastReadAt) {
    await setDoc(doc(db, 'config', inboxDocId(personKey)), { startedAt: new Date().toISOString() }, { merge: true });
    return;
  }
  const cutoff = new Date(Date.now() - FRESH_START_MS).toISOString();
  const kept = Object.fromEntries(Object.entries(items).filter(([, item]) => item && item.at >= cutoff));
  await setDoc(
    doc(db, 'config', inboxDocId(personKey)),
    { items: kept, startedAt: new Date().toISOString() },
    { merge: false },
  );
}

/** Empty this person's history. Nothing is lost on the phones' side: it is only the list. */
export async function clearInbox(personKey: string): Promise<void> {
  await setDoc(doc(db, 'config', inboxDocId(personKey)), { items: {}, lastReadAt: new Date().toISOString() });
}
