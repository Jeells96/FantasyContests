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
  onChange,
  chosen,
  onChoose,
}: {
  people: Record<string, Person>;
  pools: Pool[];
  myKey: string;
  onChange: (invites: ContestInvite[]) => void;
  /** The one group this contest is for. */
  chosen: string | null;
  onChoose: (poolId: string) => void;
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
    // One group per contest: choosing another replaces the first.
    onChange(next);
    onChoose(poolId);
  };

  const nameOf = (poolId: string) => pools.find((pool) => pool.id === poolId)?.name ?? poolId;
  return (
    <div className="card">
      <div className="section-title">
        <h2 style={{ fontSize: 15 }}>Which group is this for?</h2>
      </div>
      <div className="stack" style={{ gap: 6 }}>
        {myPools.map((poolId) => {
          const on = chosen === poolId;
          return (
            <button
              key={poolId}
              type="button"
              className={`btn btn--block${on ? ' btn--primary' : ''}`}
              onClick={() => invite(poolId)}
              aria-pressed={on}
            >
              {on ? `${nameOf(poolId)} ✓` : nameOf(poolId)}
            </button>
          );
        })}
      </div>
    </div>
  );
}
