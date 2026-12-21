import { useEffect, useState } from 'react';
import { listenInbox, type Inbox } from '../lib/push/inbox';

/** This person's notification history, kept current. */
export function useInbox(personKey: string): Inbox {
  const [inbox, setInbox] = useState<Inbox>({ items: [], unread: 0, started: null });
  useEffect(() => {
    if (!personKey) return undefined;
    return listenInbox(personKey, setInbox);
  }, [personKey]);
  return inbox;
}
