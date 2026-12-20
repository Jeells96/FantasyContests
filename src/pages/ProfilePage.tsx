import { Link } from 'react-router-dom';
import { NotifyToggle } from '../components/NotifyToggle';
import { ChevronRightIcon } from '../components/Icons';
import { useSession } from '../state/SessionContext';

/** Who you are, how you are told about things, and the way into admin. */
export function ProfilePage() {
  const { identity, personKey, forgetName, isAdmin } = useSession();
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
          onClick={() => {
            if (window.confirm('Switch to a different name on this device?')) forgetName();
          }}
        >
          <span className="settings__text">Not {identity?.firstName ?? 'you'}? Change name</span>
        </button>
      </div>
    </main>
  );
}
