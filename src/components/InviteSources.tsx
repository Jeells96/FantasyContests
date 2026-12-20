import { useEffect, useMemo, useState } from 'react';
import { invitablePeople, listenPeople, type Person } from '../lib/people';
import { listenNotifyPrefs, setInvitesFrom, type NotifyPrefs } from '../lib/push/prefs';

/**
 * One switch per person in your group: whether their invites notify you.
 *
 * Everyone starts switched on. Somebody not in a group yet sees why the list
 * is empty instead of an empty list.
 */
export function InviteSources({ personKey }: { personKey: string }) {
  const [people, setPeople] = useState<Record<string, Person> | null>(null);
  const [prefs, setPrefs] = useState<NotifyPrefs>({ muted: {} });

  useEffect(() => listenPeople(setPeople), []);
  useEffect(() => (personKey ? listenNotifyPrefs(personKey, setPrefs) : undefined), [personKey]);

  const mates = useMemo(() => (people ? invitablePeople(people, personKey) : []), [people, personKey]);
  const inGroup = Boolean(people && (people[personKey]?.pools ?? []).length > 0);

  if (!people) return null;

  if (!inGroup) {
    return (
      <div className="settings__row">
        <span className="settings__text">
          Invites from your group
          <span className="settings__sub">
            You'll be able to send and get invites once Jaren adds you to a group. Anything you miss before then
            will be sent to you.
          </span>
        </span>
      </div>
    );
  }

  return (
    <>
      {mates.map((mate) => {
        const on = !prefs.muted[mate.key];
        return (
          <label className="settings__row" key={mate.key}>
            <span className="settings__text">{mate.displayName}</span>
            <span className="toggle">
              <input
                type="checkbox"
                checked={on}
                onChange={() => {
                  // Shown at once; the listener confirms it.
                  setPrefs((current) => ({ muted: { ...current.muted, [mate.key]: on } }));
                  void setInvitesFrom(personKey, mate.key, !on);
                }}
                aria-label={`Invites from ${mate.displayName}`}
              />
            </span>
          </label>
        );
      })}
    </>
  );
}
