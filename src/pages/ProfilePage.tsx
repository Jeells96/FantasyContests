import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChangeName } from '../components/ChangeName';
import { NotifyToggle } from '../components/NotifyToggle';
import { InviteSources } from '../components/InviteSources';
import { ChevronRightIcon } from '../components/Icons';
import { useSession } from '../state/SessionContext';

/** Who you are, how you are told about things, and the way into admin. */
export function ProfilePage() {
  const { identity, personKey, forgetName, isAdmin } = useSession();
  const [changing, setChanging] = useState(false);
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

      <div className="settings-label">Notifications</div>
      <div className="settings">
        {identity ? <NotifyToggle personKey={personKey} /> : null}
      </div>

      {identity ? (
        <>
          <div className="settings-label">Invites from</div>
          <div className="settings">
            <InviteSources personKey={personKey} />
          </div>
        </>
      ) : null}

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
