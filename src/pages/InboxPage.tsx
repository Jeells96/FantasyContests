import { useEffect, useRef } from 'react';
import { InboxList } from '../components/InboxList';
import { useInbox } from '../hooks/useInbox';
import { clearInbox, markInboxRead } from '../lib/push/inbox';
import { useSession } from '../state/SessionContext';

/** Every notification this person has been sent, newest first. */
export function InboxPage() {
  const { personKey } = useSession();
  const { items, unread } = useInbox(personKey);
  // What counted as unread when the page opened, so the dots stay put while
  // they read even though looking marks everything as seen.
  const seenBefore = useRef<string | null | undefined>(undefined);
  if (seenBefore.current === undefined && items.length > 0) {
    seenBefore.current = unread > 0 ? (items[unread]?.at ?? null) : items[0].at;
  }
  useEffect(() => {
    if (personKey && unread > 0) void markInboxRead(personKey);
  }, [personKey, unread]);

  return (
    <main className="page">
      <div className="row row--between" style={{ marginBottom: 12 }}>
        <h1 className="contest-title">Your notifications</h1>
        {items.length > 0 ? (
          <button
            type="button"
            className="linkbtn"
            onClick={() => {
              if (window.confirm('Clear all your notifications?')) void clearInbox(personKey);
            }}
          >
            Clear all
          </button>
        ) : null}
      </div>
      <div className="settings">
        <InboxList items={items} lastSeen={seenBefore.current ?? null} />
      </div>
    </main>
  );
}
