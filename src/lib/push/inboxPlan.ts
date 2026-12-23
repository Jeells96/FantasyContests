/**
 * The notification history each person can read in the app.
 *
 * Kept free of Firebase so the sender (a Node script today, a Cloudflare
 * function later) and the checks can use exactly the same rules:
 *  - one entry per notification, keyed by the queue id, so a message retried
 *    after a failure is recorded once;
 *  - a newer notification with the same tag replaces the older one, the way
 *    the phone collapses them (three "new player" alerts for one person are
 *    one entry);
 *  - only the newest LIMIT are kept.
 */
export interface InboxItem {
  id: string;
  title: string;
  body: string;
  /** Where tapping it goes, relative to the app. */
  url?: string;
  kind: 'invite' | 'admin' | 'test' | 'result' | 'payment' | 'reminder' | 'entry' | 'lines' | 'sub';
  tag?: string;
  /** ISO time it was sent. */
  at: string;
}

export const INBOX_LIMIT = 50;

export function inboxDocId(personKey: string): string {
  return `inbox-${personKey}`;
}

/**
 * What to write to someone's history: ids to set and ids to delete.
 * Pure — it only reads what is there and what is arriving.
 */
export function planInbox(
  existing: Record<string, InboxItem | null | undefined>,
  arriving: InboxItem[],
  limit = INBOX_LIMIT,
): { set: Record<string, InboxItem>; remove: string[] } {
  const current = new Map<string, InboxItem>();
  for (const [id, item] of Object.entries(existing)) if (item) current.set(id, item);

  const set: Record<string, InboxItem> = {};
  const remove = new Set<string>();
  for (const item of [...arriving].sort((a, b) => a.at.localeCompare(b.at))) {
    if (item.tag) {
      for (const [id, old] of current) {
        if (id !== item.id && old.tag === item.tag) {
          current.delete(id);
          remove.add(id);
          delete set[id];
        }
      }
    }
    current.set(item.id, item);
    set[item.id] = item;
    remove.delete(item.id);
  }

  const overflow = [...current.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(limit);
  for (const item of overflow) {
    remove.add(item.id);
    delete set[item.id];
  }
  return { set, remove: [...remove] };
}

/** Newest first, and how many arrived after the person last looked. */
export function readInbox(
  items: Record<string, InboxItem | null | undefined>,
  lastReadAt: string | null | undefined,
): { items: InboxItem[]; unread: number } {
  const list = Object.values(items)
    .filter((item): item is InboxItem => Boolean(item && item.at))
    .sort((a, b) => b.at.localeCompare(a.at));
  const unread = lastReadAt ? list.filter((item) => item.at > lastReadAt).length : list.length;
  return { items: list, unread };
}
