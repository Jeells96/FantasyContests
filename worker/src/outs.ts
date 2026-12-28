/**
 * Every five minutes: rostered players ruled out in the two hours before their
 * game. Records them on the contest (which opens the swap in the app) and tells
 * each entrant holding one, once.
 *
 * Kept small for the free plan: only games in their window are looked at, and
 * each run reads at most about 900 KB of team rosters, least recently checked
 * teams first, so a busy Sunday is covered over a few runs rather than all in
 * one. It runs as its own scheduled job, so its outside calls never eat into
 * the notification run's allowance.
 */
import { DELETE, getDoc, listDocs, patchDoc, queryRange, type Change } from './firestore';
import { keysForUids } from '../../src/lib/push/lines';
import { inSubWindow, isQuestionable, isRuledOut, withBackups, type Backup, type OutPlayer, type Substitution } from '../../src/lib/engine/substitution';
import {
  gameForListing,
  injuriesFromRoster,
  outMessage,
  outNoticesDue,
  questionMessage,
  questionNoticesDue,
  questionWindowGames,
  rosterOf,
  rosterUrl,
  splitPlayerId,
  teamsToCheck,
  type OutsGame,
  type Roster,
} from '../../src/lib/push/outs';

/** Outside calls allowed per run, under the free plan's 50, after the finals check's share. */
const CALLS = 35;
/** Roster bytes read per run, to keep the run light. */
const BYTES = 900_000;

export async function checkOuts(): Promise<{ outs: number; told: number }> {
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  let calls = 1;
  let bytes = 0;
  const spend = () => calls < CALLS && ++calls > 0;
  const rows = await queryRange('contests', 'lastGameStart', iso(now), iso(now + 21 * 86_400_000));
  let people: Record<string, { uid?: string; deviceIds?: string[] }> | null = null;
  let found = 0;
  let told = 0;

  for (const row of rows) {
    if (bytes >= BYTES) break;
    const data = row.data as Record<string, any>;
    if (data.finalizedAt) continue;
    const games = (data.games ?? []) as OutsGame[];
    // Up to six hours out, for questionable tags; outs still only count inside two.
    const open = questionWindowGames(games, now);
    const teams = teamsToCheck(open, data.outChecks as Record<string, string> | undefined, now);
    if (teams.length === 0 || !spend()) continue;

    // Who has whom, as it counts now.
    const standings = await listDocs(`contests/${row.id}/standings`);
    const rosters = new Map<string, Roster>();
    const backedUp = new Map<string, Set<string>>();
    for (const standing of standings) {
      if (!spend()) break;
      const entry = await getDoc(`contests/${row.id}/entries/${standing.id}`);
      const backups = Object.values((standing.data.backups ?? {}) as unknown as Record<string, Backup>);
      backedUp.set(standing.id, new Set(backups.map((backup) => backup.for)));
      const lineup = (entry.data.lineup ?? []) as { playerId: string }[];
      if (lineup.length === 0) continue;
      rosters.set(
        standing.id,
        rosterOf(
          lineup,
          withBackups(
            standing.data.subs as unknown as Record<string, Substitution> | undefined,
            standing.data.backups as unknown as Record<string, Backup> | undefined,
            data.outs as Record<string, OutPlayer> | undefined,
          ),
          entry.data.lockedSnapshot as unknown as Record<string, { salary?: number }> | undefined,
        ),
      );
    }
    const rostered = [...new Set([...rosters.values()].flatMap((roster) => [...roster.pids]))];

    const outs: Record<string, OutPlayer> = { ...(data.outs ?? {}) };
    const questionable: Record<string, OutPlayer> = { ...(data.questionable ?? {}) };
    const changes: Change[] = [];
    for (const team of teams) {
      if (bytes >= BYTES || !spend()) break;
      let injured = new Map<string, { status: string; name?: string }>();
      try {
        const response = await fetch(rosterUrl(team.game.sport, team.teamId));
        if (response.ok) {
          const text = await response.text();
          bytes += text.length;
          injured = injuriesFromRoster(JSON.parse(text));
        }
      } catch {
        // This team is looked at again on a later run.
      }
      changes.push([['outChecks', team.key], iso(now)]);
      for (const pid of rostered) {
        if (outs[pid]) continue;
        if (gameForListing(pid, team.teamId, team.game.sport, games) !== team.game.id) continue;
        const hit = injured.get(splitPlayerId(pid).athlete);
        if (hit && isRuledOut(hit.status) && inSubWindow(team.game as never, now)) {
          outs[pid] = { status: hit.status, ...(hit.name ? { name: hit.name } : {}), gameId: team.game.id, at: iso(now) };
          changes.push([['outs', pid], outs[pid]]);
          found += 1;
          continue;
        }
        // In doubt, or ruled out before the swap opens: shown, with a backup to pick.
        if (hit && (isQuestionable(hit.status) || isRuledOut(hit.status))) {
          if (questionable[pid]?.status !== hit.status) {
            questionable[pid] = { status: hit.status, ...(hit.name ? { name: hit.name } : {}), gameId: team.game.id, at: iso(now) };
            changes.push([['questionable', pid], questionable[pid]]);
          }
        } else if (questionable[pid]) {
          // Cleared to play.
          delete questionable[pid];
          changes.push([['questionable', pid], DELETE]);
        }
      }
    }

    // Tell each entrant holding one, once.
    const due = outNoticesDue(rosters, outs, games, (data.outNotices ?? {}) as Record<string, unknown>, now);
    for (const notice of due) changes.push([['outNotices', `${notice.uid}|${notice.pid}`], iso(now)]);
    // And each holding a doubtful player with no backup yet, once.
    const doubts = questionNoticesDue(rosters, questionable, backedUp, (data.qNotices ?? {}) as Record<string, unknown>, now, games);
    for (const notice of doubts) changes.push([['qNotices', `${notice.uid}|${notice.pid}`], iso(now)]);
    if (changes.length > 0 && spend()) await patchDoc(`contests/${row.id}`, changes);

    if (due.length > 0 || doubts.length > 0) {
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
      for (const notice of doubts) {
        const to = keysForUids(people ?? {}, new Set([notice.uid]));
        if (to.length === 0) continue;
        queued.push([
          ['pending', `q-${row.id}-${notice.uid}-${notice.pid}`],
          {
            to,
            kind: 'sub',
            ...questionMessage(String(data.name ?? 'your contest'), notice.out),
            url: `contest/${row.id}?go=swap`,
            tag: `q-${row.id}-${notice.pid}`,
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
