import { Link } from 'react-router-dom';
import type { InboxItem } from '../lib/push/inbox';

/** Notifications as rows: what it said, and when. Unread ones carry a dot. */
export function InboxList({ items, lastSeen }: { items: InboxItem[]; lastSeen: string | null }) {
  if (items.length === 0) {
    return (
      <div className="settings__row">
        <span className="settings__text settings__sub" style={{ marginTop: 0 }}>
          Nothing yet. Invites and alerts will show up here.
        </span>
      </div>
    );
  }
  return (
    <>
      {items.map((item) => {
        const unread = !lastSeen || item.at > lastSeen;
        const body = (
          <>
            <span className={`inbox__dot${unread ? ' inbox__dot--on' : ''}`} aria-hidden="true" />
            <span className="settings__text">
              <span className="inbox__title">{item.title}</span>
              <span className="settings__sub">{item.body}</span>
            </span>
            <span className="inbox__when">{ago(item.at)}</span>
          </>
        );
        return item.url ? (
          <Link key={item.id} to={`/${item.url.replace(/^\//, '')}`} className="settings__row inbox__row">
            {body}
          </Link>
        ) : (
          <div key={item.id} className="settings__row inbox__row">
            {body}
          </div>
        );
      })}
    </>
  );
}

function ago(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
