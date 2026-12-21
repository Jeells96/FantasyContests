import { addInvites, getContestsOwnedBy, getGroupContests } from './db';
import { deriveStatus } from './engine/contestState';
import { displayKey } from './personKey';
import { loadPeople, loadPools, setPersonPools, type Person } from './people';
import { OWNER_KEY } from './owner';
import { notifyPeople } from './push/notify';
import type { Contest, ContestInvite } from '../types';

/**
 * Someone has just been put in a group. Give them what they missed.
 *
 * Until they are in a group nobody can invite them and they cannot invite
 * anybody, so two things may have piled up while they waited:
 *
 *  - contests the group opened that they were never invited to, and
 *  - contests they started themselves, which reached nobody.
 *
 * Only contests still open are worth announcing — a contest that has locked
 * cannot be joined, so telling anyone about it is noise. Each invite goes
 * through the same queue and the same rules as any other: the sender must
 * share the group, and anyone who switched that sender off is not told.
 */
export interface CatchUpDeps {
  getGroupContests: typeof getGroupContests;
  getContestsOwnedBy: typeof getContestsOwnedBy;
  addInvites: typeof addInvites;
  notifyPeople: typeof notifyPeople;
}

const LIVE: CatchUpDeps = { getGroupContests, getContestsOwnedBy, addInvites, notifyPeople };

export async function catchUpNewMember(
  person: Person,
  poolId: string,
  people: Record<string, Person>,
  deps: CatchUpDeps = LIVE,
): Promise<{ received: number; sent: number }> {
  const asInvite = (p: Person): ContestInvite => ({
    key: p.key,
    firstName: p.firstName,
    lastName: p.lastName,
    displayName: p.displayName,
  });
  const ownerKeyOf = (contest: Contest): string | undefined =>
    Object.values(people).find((p) => p.uid === contest.ownerId || p.deviceIds.includes(contest.ownerId))?.key ??
    (displayKey(contest.ownerName ?? '') || undefined);
  const mine = new Set([person.uid, ...person.deviceIds].filter(Boolean));
  const stillOpen = (contest: Contest) => deriveStatus(contest) === 'open';

  let received = 0;
  let sent = 0;

  // ---- what the group started while they waited ----
  for (const contest of (await deps.getGroupContests(poolId)).filter(stillOpen)) {
    if (mine.has(contest.ownerId)) continue;
    if ((contest.inviteKeys ?? []).includes(person.key)) continue;
    // Already in it (joined by code or link), or turned it down: nothing to invite to.
    if ((contest.members ?? []).some((id) => mine.has(id))) continue;
    if ((contest.declinedBy ?? []).some((id) => mine.has(id))) continue;
    // Left off on purpose by the creator.
    if ((contest.uninvitedKeys ?? []).includes(person.key)) continue;
    await deps.addInvites(contest.id, [asInvite(person)]);
    const from = ownerKeyOf(contest);
    await deps.notifyPeople(
      [person.key],
      {
        title: 'You have been invited',
        body: `${contest.ownerName || 'Someone'} invited you to ${contest.name}`,
        url: `invite/${contest.id}`,
        tag: `invite-${contest.id}`,
      },
      { kind: 'invite', from },
    );
    received += 1;
  }

  // ---- what they started while they waited ----
  const members = Object.values(people).filter((p) => p.key !== person.key && p.pools.includes(poolId));
  for (const contest of (await deps.getContestsOwnedBy([...mine])).filter(stillOpen)) {
    const already = new Set(contest.inviteKeys ?? []);
    const fresh = members.filter((p) => !already.has(p.key));
    if (fresh.length === 0 && (contest.poolIds ?? []).includes(poolId)) continue;
    await deps.addInvites(contest.id, fresh.map(asInvite), poolId);
    if (fresh.length > 0) {
      await deps.notifyPeople(
        fresh.map((p) => p.key),
        {
          title: 'You have been invited',
          body: `${person.displayName} invited you to ${contest.name}`,
          url: `invite/${contest.id}`,
          tag: `invite-${contest.id}`,
        },
        { kind: 'invite', from: person.key },
      );
      sent += 1;
    }
  }

  return { received, sent };
}

/**
 * Joining a contest by its code puts you in that contest's group.
 *
 * A contest belongs to exactly one group, so a code shared by someone in the
 * group is as good as the owner adding you by hand: you are added to it, sent
 * the open invites you would otherwise have missed, and the owner is told who
 * arrived and where. Nothing happens when you are already in the group, or the
 * contest has no group (started by someone not yet in one).
 */
export async function adoptContestGroup(contest: Contest, myKey: string): Promise<void> {
  const groups = contest.poolIds ?? [];
  if (!myKey || groups.length === 0) return;
  try {
    const [people, pools] = await Promise.all([loadPeople(), loadPools()]);
    const me = people[myKey];
    if (!me) return;
    const missing = groups.filter((pool) => !me.pools.includes(pool));
    if (missing.length === 0) return;

    const next = [...me.pools, ...missing];
    await setPersonPools(myKey, next);
    const updated: Person = { ...me, pools: next };
    const directory = { ...people, [myKey]: updated };
    for (const pool of missing) await catchUpNewMember(updated, pool, directory);

    const names = missing.map((id) => pools.find((pool) => pool.id === id)?.name ?? id).join(' and ');
    await notifyPeople(
      [OWNER_KEY],
      {
        title: 'Added to a group',
        // Not "joined": opening an invite is not entering. Entering is a lineup.
        body: `${me.displayName} was added to ${names} from an invite to ${contest.name}.`,
        url: 'admin',
        tag: `joined-${myKey}`,
      },
      { kind: 'admin' },
    );
  } catch {
    // Joining the contest itself already happened; the group can be set by hand.
  }
}
