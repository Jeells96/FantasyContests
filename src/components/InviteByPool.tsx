import { useMemo } from 'react';
import type { Person, Pool } from '../lib/people';
import type { ContestInvite } from '../types';

/**
 * Opening a contest to the people you play with.
 *
 * A pool is already the guest list, so there is nothing to pick: one button
 * opens the contest to it. Nobody is named — the creator knows who they play
 * with, and a roll call of eleven friends is noise on the way to publishing.
 *
 * The pool is only named when someone belongs to more than one, because then
 * which group is a real question. Even then it asks which group, never which
 * people.
 *
 * Underneath this is still a list of invitations, which is what makes the
 * contest arrive with the creator's name on it rather than merely being
 * findable by the pool.
 */
export function InviteByPool({
  people,
  pools,
  myKey,
  invites,
  onChange,
}: {
  people: Record<string, Person>;
  pools: Pool[];
  myKey: string;
  invites: ContestInvite[];
  onChange: (invites: ContestInvite[]) => void;
}) {
  const myPools = people[myKey]?.pools ?? [];

  const membersOf = useMemo(
    () => (poolId: string) =>
      Object.values(people)
        .filter((person) => person.key !== myKey && person.pools.includes(poolId))
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [people, myKey],
  );

  // In one group (or none) there is nothing to ask: the whole group is invited
  // when the contest is published.
  if (myPools.length < 2) return null;

  const invite = (poolId: string) => {
    const next = membersOf(poolId).map((person) => ({
      key: person.key,
      firstName: person.firstName,
      lastName: person.lastName,
      displayName: person.displayName,
    }));
    // Added to whoever is already invited, so inviting a second pool keeps the first.
    const byKey = new Map(invites.map((entry) => [entry.key, entry]));
    for (const entry of next) byKey.set(entry.key, entry);
    onChange([...byKey.values()]);
  };

  const nameOf = (poolId: string) => pools.find((pool) => pool.id === poolId)?.name ?? poolId;
  /** Which of this person's pools are already fully invited. */
  const invitedKeys = new Set(invites.map((entry) => entry.key));
  const invitedPools = myPools.filter((poolId) => {
    const members = membersOf(poolId);
    return members.length > 0 && members.every((person) => invitedKeys.has(person.key));
  });
  return (
    <div className="card">
      <div className="section-title">
        <h2 style={{ fontSize: 15 }}>Which group is this for?</h2>
        {invites.length > 0 ? (
          <button type="button" className="btn btn--sm btn--ghost" onClick={() => onChange([])}>
            Clear
          </button>
        ) : null}
      </div>
      <div className="stack" style={{ gap: 6 }}>
        {myPools.map((poolId) => {
          const already = invitedPools.includes(poolId);
          return (
            <button
              key={poolId}
              type="button"
              className={`btn btn--block${already ? ' btn--primary' : ''}`}
              onClick={() => invite(poolId)}
              disabled={already}
              aria-pressed={already}
            >
              {already ? `${nameOf(poolId)} ✓` : nameOf(poolId)}
            </button>
          );
        })}
      </div>
    </div>
  );
}
