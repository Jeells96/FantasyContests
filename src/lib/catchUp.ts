import { addInvites, getContestsOwnedBy, getGroupContests } from './db';
import { deriveStatus } from './engine/contestState';
import { displayKey } from './personKey';
import type { Person } from './people';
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
    await deps.addInvites(contest.id, [asInvite(person)]);
    const from = ownerKeyOf(contest);
    await deps.notifyPeople(
      [person.key],
      {
        title: 'You have been invited',
        body: `${contest.ownerName || 'Someone'} invited you to ${contest.name}`,
        url: `contest/${contest.id}`,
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
          url: `contest/${contest.id}`,
          tag: `invite-${contest.id}`,
        },
        { kind: 'invite', from: person.key },
      );
      sent += 1;
    }
  }

  return { received, sent };
}
