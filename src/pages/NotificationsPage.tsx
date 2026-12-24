import { useEffect, useMemo, useState } from 'react';
import { invitablePeople, listenPeople, type Person } from '../lib/people';
import { listenNotifyPrefs, setInvitesFrom, type NotifyPrefs } from '../lib/push/prefs';
import { OWNER_FIRST_NAME } from '../lib/owner';
import { useSession } from '../state/SessionContext';

/** Notification settings: whose invites to allow. Notifications themselves are always on. */
export function NotificationsPage() {
  const { personKey } = useSession();
  const [people, setPeople] = useState<Record<string, Person> | null>(null);
  const [prefs, setPrefs] = useState<NotifyPrefs>({ muted: {} });
  const [open, setOpen] = useState(false);

  useEffect(() => listenPeople(setPeople), []);
  useEffect(() => (personKey ? listenNotifyPrefs(personKey, setPrefs) : undefined), [personKey]);

  const mates = useMemo(() => (people ? invitablePeople(people, personKey) : []), [people, personKey]);
  const inGroup = Boolean(people && (people[personKey]?.pools ?? []).length > 0);
  const allowed = mates.filter((mate) => !prefs.muted[mate.key]).length;
  const summary =
    mates.length === 0 ? '' : allowed === mates.length ? 'Everyone' : allowed === 0 ? 'No one' : `${allowed} of ${mates.length}`;

  return (
    <main className="page">
      <h1 className="contest-title" style={{ marginBottom: 4 }}>
        Notifications
      </h1>

      <div className="settings-label">This phone</div>
      <div className="settings">
        {/* Required for the app, so there is no off switch here. */}
        <div className="settings__row">
          <span className="settings__text">
            Notifications are on
            <span className="settings__sub">The app needs them. Turning them off in your phone's Settings pauses the app until they're back on.</span>
          </span>
        </div>
      </div>

      <div className="settings-label">Invites</div>
      <div className="settings">
        {!people ? null : !inGroup ? (
          <div className="settings__row">
            <span className="settings__text">
              Allow invites from
              <span className="settings__sub">
                You can send and get invites once {OWNER_FIRST_NAME} adds you to a group. Anything you miss before then
                will be sent to you.
              </span>
            </span>
          </div>
        ) : (
          <>
            {/* A drop-down: closed, it says who is allowed; open, it lists them. */}
            <button
              type="button"
              className="settings__row"
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
            >
              <span className="settings__text">Allow invites from</span>
              <span className="settings__value">{summary}</span>
              <span className={`settings__chev settings__chev--drop${open ? ' settings__chev--open' : ''}`}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                  <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
            </button>
            {open
              ? mates.map((mate) => {
                  const on = !prefs.muted[mate.key];
                  return (
                    <label className="settings__row settings__row--nested" key={mate.key}>
                      <span className="settings__text">{mate.displayName}</span>
                      <span className="toggle">
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={() => {
                            setPrefs((current) => ({ muted: { ...current.muted, [mate.key]: on } }));
                            void setInvitesFrom(personKey, mate.key, !on);
                          }}
                          aria-label={`Allow invites from ${mate.displayName}`}
                        />
                      </span>
                    </label>
                  );
                })
              : null}
          </>
        )}
      </div>
    </main>
  );
}
