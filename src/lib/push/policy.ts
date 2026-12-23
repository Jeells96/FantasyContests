/**
 * Who may notify whom, decided in one place.
 *
 * The scheduled sender applies this to every queued invite; the checks test it
 * directly. Invites only travel between people who share a group, and never to
 * someone who has switched that sender off. Messages to the owner and tests to
 * yourself are not invites and are not filtered.
 */
export interface PolicyPeople {
  [key: string]: { pools?: string[] } | null | undefined;
}
export interface PolicyPrefs {
  [key: string]: { muted?: Record<string, boolean> } | null | undefined;
}

export function poolsOf(people: PolicyPeople, key: string): string[] {
  const pools = people[key]?.pools;
  return Array.isArray(pools) ? pools : [];
}

export function inviteAllowed(people: PolicyPeople, prefs: PolicyPrefs, from: string | undefined, to: string): boolean {
  if (!from || !to || from === to) return false;
  const mine = poolsOf(people, from);
  if (mine.length === 0) return false;
  if (!poolsOf(people, to).some((pool) => mine.includes(pool))) return false;
  return !prefs[to]?.muted?.[from];
}

export function recipientsFor(
  kind: 'invite' | 'admin' | 'test' | 'result' | 'payment' | 'reminder' | 'entry' | 'lines' | 'sub',
  people: PolicyPeople,
  prefs: PolicyPrefs,
  from: string | undefined,
  to: string[],
): string[] {
  if (kind !== 'invite') return [...new Set(to)];
  return [...new Set(to)].filter((key) => inviteAllowed(people, prefs, from, key));
}
