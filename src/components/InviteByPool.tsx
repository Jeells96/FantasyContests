import { useEffect, useMemo, useState } from 'react';
import {
  groupMembers,
  groupPools,
  invitedByDefault,
  loadInviteChoices,
  subGroupsOf,
  type InviteChoices,
  type Person,
  type Pool,
} from '../lib/people';
import { OWNER_KEY } from '../lib/owner';
import type { Contest } from '../types';

export interface InviteSelection {
  /** The one group this contest is for, or null when there is none. */
  groupId: string | null;
  /** Everyone in the group, checked or not. */
  members: Person[];
  /** Keys of the members checked. */
  invited: Set<string>;
  /** What to remember for this creator and group: only choices that differ from the default. */
  choices: InviteChoices;
}

/**
 * Who a contest goes to.
 *
 * Everyone in your group is checked to start with, so publishing without
 * opening the list invites the whole group. Open it to uncheck anyone; what you
 * change is remembered for your next contest in that group. Sub-groups marked
 * off by default (Kids and spouses) start unchecked unless you are in them too.
 *
 * Someone in two groups first says which group the contest is for.
 */
export function InviteByPool({
  people,
  pools,
  myKey,
  chosen,
  onChoose,
  existing,
  onChange,
}: {
  people: Record<string, Person>;
  pools: Pool[];
  myKey: string;
  chosen: string | null;
  onChoose: (poolId: string) => void;
  /** Set when editing: who is already invited is the starting point. */
  existing: Contest | null;
  onChange: (selection: InviteSelection) => void;
}) {
  const myPools = people[myKey]?.pools ?? [];
  const groups = groupPools(myPools, pools);
  const groupId = groups.length === 1 ? groups[0] : chosen && groups.includes(chosen) ? chosen : null;
  const members = useMemo(() => (groupId ? groupMembers(people, groupId, myKey) : []), [people, groupId, myKey]);

  const [open, setOpen] = useState(false);
  /** This creator's remembered choices for the group; null while loading. */
  const [saved, setSaved] = useState<InviteChoices | null>(null);
  /** Changes made on this screen, on top of the remembered ones. */
  const [local, setLocal] = useState<InviteChoices>({});

  useEffect(() => {
    setSaved(null);
    setLocal({});
    if (!groupId || !myKey) return;
    let cancelled = false;
    void loadInviteChoices(myKey, groupId).then((choices) => !cancelled && setSaved(choices));
    return () => {
      cancelled = true;
    };
  }, [groupId, myKey]);

  const defaultFor = (member: Person) => (groupId ? invitedByDefault(member, myPools, groupId, pools) : true);
  const startFor = (member: Person): boolean => {
    // Editing: whoever was left off stays off, everyone else stays on.
    if (existing && (existing.poolIds ?? []).includes(groupId ?? '')) {
      return !(existing.uninvitedKeys ?? []).includes(member.key);
    }
    return saved?.[member.key] ?? defaultFor(member);
  };
  const isOn = (member: Person) => local[member.key] ?? startFor(member);
  const invited = new Set(members.filter(isOn).map((member) => member.key));

  // Report every change, so publishing always has the current list.
  const signature = `${groupId}|${[...invited].sort().join(',')}|${saved === null}`;
  useEffect(() => {
    const choices: InviteChoices = {};
    for (const member of members) {
      const on = invited.has(member.key);
      if (on !== defaultFor(member)) choices[member.key] = on;
    }
    onChange({ groupId, members, invited, choices });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  if (groups.length === 0) return null;

  // Group names are Jaren's own labels: only he sees them. Everyone else sees
  // a group as the people in it.
  const isOwner = myKey === OWNER_KEY;
  const peopleIn = (poolId: string) => {
    const names = groupMembers(people, poolId, myKey).map((member) => member.firstName);
    return names.length === 0 ? 'Just you' : names.length <= 3 ? names.join(', ') : `${names.slice(0, 2).join(', ')} +${names.length - 2}`;
  };
  const nameOf = (poolId: string) => (isOwner ? pools.find((pool) => pool.id === poolId)?.name ?? poolId : peopleIn(poolId));
  const setAll = (on: boolean) => setLocal(Object.fromEntries(members.map((member) => [member.key, on])));

  return (
    <div className="card">
      <div className="section-title">
        <h2 style={{ fontSize: 15 }}>Invites</h2>
      </div>

      {groups.length > 1 ? (
        <div className="stack" style={{ gap: 6, marginBottom: 12 }}>
          <span className="tiny muted">Which group is this for?</span>
          {groups.map((poolId) => {
            const on = groupId === poolId;
            return (
              <button
                key={poolId}
                type="button"
                className={`btn btn--block${on ? ' btn--primary' : ''}`}
                onClick={() => onChoose(poolId)}
                aria-pressed={on}
              >
                {on ? `${nameOf(poolId)} ✓` : nameOf(poolId)}
              </button>
            );
          })}
        </div>
      ) : null}

      {groupId ? (
        members.length === 0 ? (
          <p className="tiny muted" style={{ margin: 0 }}>
            Nobody else is in {isOwner ? nameOf(groupId) : 'your group'} yet.
          </p>
        ) : (
          <>
            <button
              type="button"
              className="invitepick__toggle"
              onClick={() => setOpen((value) => !value)}
              aria-expanded={open}
            >
              <span>
                Inviting <strong>{invited.size}</strong> of {members.length}
                {isOwner ? ` in ${nameOf(groupId)}` : ''}
              </span>
              <span className={`invitepick__chev${open ? ' invitepick__chev--open' : ''}`} aria-hidden="true">
                ▾
              </span>
            </button>

            {open ? (
              <div className="invitepick">
                <div className="invitepick__bulk">
                  <button type="button" className="linkbtn" onClick={() => setAll(true)}>
                    Select all
                  </button>
                  <button type="button" className="linkbtn" onClick={() => setAll(false)}>
                    Clear all
                  </button>
                </div>
                {members.map((member) => {
                  const tags = subGroupsOf(member, groupId, pools);
                  return (
                    <label className="invitepick__row" key={member.key}>
                      <input
                        type="checkbox"
                        checked={invited.has(member.key)}
                        onChange={(event) => setLocal((current) => ({ ...current, [member.key]: event.target.checked }))}
                      />
                      <span className="invitepick__name">{member.displayName}</span>
                      {(isOwner ? tags : []).map((tag) => (
                        <span className="pill invitepick__tag" key={tag.id}>
                          {tag.name}
                        </span>
                      ))}
                    </label>
                  );
                })}
                <p className="tiny faint" style={{ margin: '8px 0 0' }}>
                  Your picks are remembered for your next contest{isOwner ? ` in ${nameOf(groupId)}` : ''}.
                </p>
              </div>
            ) : null}
          </>
        )
      ) : null}
    </div>
  );
}
