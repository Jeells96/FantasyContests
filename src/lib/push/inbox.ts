import { doc, onSnapshot, setDoc, type Unsubscribe } from 'firebase/firestore';
import { db } from '../firebase';
import { inboxDocId, readInbox, type InboxItem } from './inboxPlan';

export type { InboxItem };

export interface Inbox {
  items: InboxItem[];
  unread: number;
}

/** This person's notification history, as the sender recorded it. */
export function listenInbox(personKey: string, onChange: (inbox: Inbox) => void): Unsubscribe {
  return onSnapshot(
    doc(db, 'config', inboxDocId(personKey)),
    (snapshot) => {
      const data = snapshot.data() as { items?: Record<string, InboxItem>; lastReadAt?: string } | undefined;
      onChange(readInbox(data?.items ?? {}, data?.lastReadAt));
    },
    () => onChange({ items: [], unread: 0 }),
  );
}

/** Everything up to now has been seen. */
export async function markInboxRead(personKey: string): Promise<void> {
  await setDoc(doc(db, 'config', inboxDocId(personKey)), { lastReadAt: new Date().toISOString() }, { merge: true });
}
