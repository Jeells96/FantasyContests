/**
 * Every five minutes: rostered players ruled out in the two hours before their
 * game. Records them on the contest (which opens the swap in the app) and tells
 * each entrant holding one, once.
 *
 * Kept small for the free plan: only games in the window are looked at, the
 * per-team injury lists are a few hundred bytes, and details are fetched only
 * for rostered players who appear on them. It runs as its own scheduled job, so
 * its outside calls never eat into the notification run's allowance.
 */
import { getDoc, listDocs, patchDoc, queryRange, type Change } from './firestore';
import { keysForUids } from '../../src/lib/push/lines';
import { isRuledOut, type OutPlayer, type Substitution } from '../../src/lib/engine/substitution';
import {
  INJURY_PATHS,
  athleteFromRef,
  gameForListing,
  outMessage,
  outNoticesDue,
  rosterOf,
  splitPlayerId,
  windowGames,
  type OutsGame,
  type Roster,
} from '../../src/lib/push/outs';

/** Outside calls allowed per run, under the free plan's 50. */
const BUDGET = 45;

async function fetchJson(url: string): Promise<any> {
  try {
    const response = await fetch(url.replace(/^http:/, 'https:'));
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

export async function checkOuts(): Promise<{ outs: number; told: number }> {
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  let calls = 1;
  const spend = () => calls < BUDGET && ++calls > 0;
  const rows = await queryRange('contests', 'lastGameStart', iso(now), iso(now + 21 * 86_400_000));
  let people: Record<string, { uid?: string; deviceIds?: string[] }> | null = null;
  let found = 0;
  let told = 0;

  for (const row of rows) {
    const data = row.data as Record<string, any>;
    if (data.finalizedAt) continue;
    const games = (data.games ?? []) as OutsGame[];
    const open = windowGames(games, now);
    if (open.length === 0 || !spend()) continue;

    // Who has whom, as it counts now.
    const standings = await listDocs(`contests/${row.id}/standings`);
    const rosters = new Map<string, Roster>();
    for (const standing of standings) {
      if (!spend()) break;
      const entry = await getDoc(`contests/${row.id}/entries/${standing.id}`);
      const lineup = (entry.data.lineup ?? []) as { playerId: string }[];
      if (lineup.length === 0) continue;
      rosters.set(
        standing.id,
        rosterOf(
          lineup,
          standing.data.subs as unknown as Record<string, Substitution> | undefined,
          entry.data.lockedSnapshot as unknown as Record<string, { salary?: number }> | undefined,
        ),
      );
    }
    const rostered = new Set([...rosters.values()].flatMap((roster) => [...roster.pids]));

    // Everyone on an injury list for a team playing in the window.
    const injured = new Map<string, { ref: string; teamId: string; game: OutsGame }>();
    for (const game of open) {
      for (const team of [game.home, game.away]) {
        if (!spend()) break;
        const list = await fetchJson(
          `https://sports.core.api.espn.com/v2/sports/${INJURY_PATHS[game.sport]}/teams/${team.id}/injuries?limit=100`,
        );
        for (const item of list?.items ?? []) {
          const athlete = athleteFromRef(String(item?.$ref ?? ''));
          if (athlete) injured.set(`${game.sport}:${athlete}`, { ref: String(item.$ref), teamId: String(team.id), game });
        }
      }
    }

    // Rostered and on a list: is he actually out, for this game?
    const outs: Record<string, OutPlayer> = { ...(data.outs ?? {}) };
    const changes: Change[] = [];
    for (const pid of rostered) {
      if (outs[pid]) continue;
      const { athlete } = splitPlayerId(pid);
      for (const game of open) {
        const hit = injured.get(`${game.sport}:${athlete}`);
        if (!hit || hit.game.id !== game.id) continue;
        if (gameForListing(pid, hit.teamId, game.sport, games) !== game.id) continue;
        if (!spend()) break;
        const injury = await fetchJson(hit.ref);
        if (!isRuledOut(injury?.status)) continue;
        let name: string | undefined;
        if (injury?.athlete?.$ref && spend()) name = (await fetchJson(String(injury.athlete.$ref)))?.displayName;
        outs[pid] = { status: String(injury.status), ...(name ? { name } : {}), gameId: game.id, at: iso(now) };
        changes.push([['outs', pid], outs[pid]]);
        found += 1;
      }
    }

    // Tell each entrant holding one, once.
    const due = outNoticesDue(rosters, outs, games, (data.outNotices ?? {}) as Record<string, unknown>, now);
    for (const notice of due) changes.push([['outNotices', `${notice.uid}|${notice.pid}`], iso(now)]);
    if (changes.length > 0 && spend()) await patchDoc(`contests/${row.id}`, changes);

    if (due.length > 0) {
      if (!people && spend()) {
        people = ((await getDoc('config/people')).data.people ?? {}) as unknown as Record<string, { uid?: string; deviceIds?: string[] }>;
      }
      const queued: Change[] = [];
      for (const notice of due) {
        const to = keysForUids(people ?? {}, new Set([notice.uid]));
        if (to.length === 0) continue;
        queued.push([
          ['pending', `out-${row.id}-${notice.uid}-${notice.pid}`],
          {
            to,
            kind: 'sub',
            ...outMessage(String(data.name ?? 'your contest'), notice.out, notice.salary),
            url: `contest/${row.id}?go=swap`,
            tag: `out-${row.id}-${notice.pid}`,
            createdAt: iso(now),
          },
        ]);
      }
      if (queued.length > 0 && spend()) {
        await patchDoc('config/push-outbox', queued);
        told += queued.length;
      }
    }
  }
  return { outs: found, told };
}
