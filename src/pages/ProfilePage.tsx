import { useEffect, useRef, useState } from 'react';
import { InboxList } from '../components/InboxList';
import { useInbox } from '../hooks/useInbox';
import { markInboxRead } from '../lib/push/inbox';
import { Link } from 'react-router-dom';
import { ChangeName } from '../components/ChangeName';
import { ChevronRightIcon } from '../components/Icons';
import { useSession } from '../state/SessionContext';

/** Who you are, how you are told about things, and the way into admin. */
export function ProfilePage() {
  const { identity, personKey, forgetName, isAdmin } = useSession();
  const [changing, setChanging] = useState(false);
  const { items, unread } = useInbox(personKey);
  // Freeze what was unread on arrival so the dots stay while they read.
  const seenBefore = useRef<string | null | undefined>(undefined);
  if (seenBefore.current === undefined && items.length > 0) {
    seenBefore.current = unread > 0 ? (items[unread]?.at ?? null) : items[0].at;
  }
  useEffect(() => {
    if (personKey && unread > 0) void markInboxRead(personKey);
  }, [personKey, unread]);
  const initials = identity
    ? `${identity.firstName.charAt(0)}${identity.lastName.charAt(0)}`.toUpperCase()
    : '?';

  return (
    <main className="page">
      <div className="profile-head">
        <span className="profile-head__avatar">{initials}</span>
        <div style={{ minWidth: 0 }}>
          <h1 className="profile-head__name">{identity?.displayName ?? 'Not signed in'}</h1>
        </div>
      </div>

      {/* What the badges were about. */}
      <div className="settings-label settings-label--row">
        <span>Your notifications</span>
        {items.length > 5 ? (
          <Link to="/me/inbox" className="settings-label__link">
            See all
          </Link>
        ) : null}
      </div>
      <div className="settings">
        <InboxList items={items.slice(0, 5)} lastSeen={seenBefore.current ?? null} />
      </div>

      <div className="settings-label">Settings</div>
      <div className="settings">
        <Link to="/me/notifications" className="settings__row">
          <span className="settings__text">Notification settings</span>
          <span className="settings__chev">
            <ChevronRightIcon />
          </span>
        </Link>
      </div>

      <div className="settings-label">Account</div>
      <div className="settings">
        <Link to="/admin" className="settings__row">
          <span className="settings__text">Admin{isAdmin ? ' (unlocked)' : ''}</span>
          <span className="settings__chev">
            <ChevronRightIcon />
          </span>
        </Link>
        <button
          type="button"
          className="settings__row settings__row--danger"
          onClick={() => setChanging(true)}
        >
          <span className="settings__text">Change name</span>
        </button>
      </div>

      {changing && identity ? (
        <ChangeName
          personKey={personKey}
          displayName={identity.displayName}
          isAdmin={isAdmin}
          onClose={() => setChanging(false)}
          onConfirmed={() => {
            setChanging(false);
            forgetName();
          }}
        />
      ) : null}
    </main>
  );
}
