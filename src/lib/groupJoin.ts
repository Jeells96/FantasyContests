/**
 * Joining a group from its QR code.
 *
 * Each group can have a private join code. Its link (printed as a QR code for
 * the office) carries the code, not the group's name, so it cannot be edited
 * into a link for a different group. Whoever signs in from it is added to the
 * group, gets the group's open invites, and Jaren is told.
 */
import { catchUpNewMember } from './catchUp';
import { OWNER_KEY } from './owner';
import { loadPeople, loadPools, savePools, setPersonPools, type Pool } from './people';
import { notifyPeople } from './push/notify';

function newCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
}

/** The group's join code, made the first time it is asked for. */
export async function ensureGroupCode(poolId: string): Promise<string> {
  const pools = await loadPools();
  const pool = pools.find((entry) => entry.id === poolId);
  if (!pool) throw new Error('That group no longer exists.');
  if (pool.joinCode) return pool.joinCode;
  const code = newCode();
  await savePools(pools.map((entry) => (entry.id === poolId ? { ...entry, joinCode: code } : entry)));
  return code;
}

/** The link a group's QR code opens. */
export function groupLink(code: string): string {
  const base = `${window.location.origin}${(import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/'}`.replace(/\/+$/, '');
  return `${base}/?group=${code}`;
}

export interface GroupJoinDeps {
  loadPools: typeof loadPools;
  loadPeople: typeof loadPeople;
  setPersonPools: typeof setPersonPools;
  catchUp: typeof catchUpNewMember;
  notify: typeof notifyPeople;
}

const LIVE: GroupJoinDeps = { loadPools, loadPeople, setPersonPools, catchUp: catchUpNewMember, notify: notifyPeople };

/**
 * Put this person in the group the code belongs to. Returns the group, 'bad-code'
 * when the code matches no group, or null when the person is not known yet.
 */
export async function joinGroupByCode(
  code: string,
  personKey: string,
  deps: GroupJoinDeps = LIVE,
): Promise<Pool | 'bad-code' | null> {
  const [pools, people] = await Promise.all([deps.loadPools(), deps.loadPeople()]);
  const pool = pools.find((entry) => entry.joinCode && entry.joinCode === code);
  const me = people[personKey];
  if (!pool) return 'bad-code';
  if (!me) return null;
  if (me.pools.includes(pool.id)) return pool;
  const next = [...new Set([...me.pools, ...(pool.parent ? [pool.parent] : []), pool.id])];
  await deps.setPersonPools(personKey, next);
  const updated = { ...me, pools: next };
  // What the group already has open reaches them now, as for anyone added.
  await deps.catchUp(updated, pool.parent ?? pool.id, { ...people, [personKey]: updated }).catch(() => undefined);
  await deps
    .notify(
      [OWNER_KEY],
      {
        title: 'Added to a group',
        body: `${me.displayName} joined ${pool.name} with its QR code.`,
        url: 'admin',
        tag: `joined-${personKey}`,
      },
      { kind: 'admin' },
    )
    .catch(() => undefined);
  return pool;
}
