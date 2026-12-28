/**
 * Every five minutes: contests whose last game has ended get one "it's final"
 * notification to everyone in them. Opening it works out the winner in the app,
 * which sends the result and the money messages.
 *
 * Cheap on purpose: one small scoreboard read per sport and day, and a contest
 * is only looked at once its last game could plausibly be over.
 */
import { getDoc, listDocs, patchDoc, PreconditionFailed, queryRange } from './firestore';
import { keysForUids } from '../../src/lib/push/lines';
import {
  awaitingFinal,
  finalMessage,
  finishedOnEspn,
  finishedOnMlb,
  gamesToLookUp,
  lookups,
  TOO_LATE_MS,
  type FinalsContest,
} from '../../src/lib/push/finals';

/** Outside calls this job may make, leaving the rest of the run's allowance to the outs check. */
export const FINALS_CALLS = 10;

export async function checkFinals(): Promise<number> {
  const now = Date.now();
  let calls = 1;
  const rows = await queryRange(
    'contests',
    'lastGameStart',
    new Date(now - TOO_LATE_MS).toISOString(),
    new Date(now).toISOString(),
  );
  const finished = new Map<string, Set<string>>();
  let people: Record<string, { uid?: string; deviceIds?: string[] }> | null = null;
  let told = 0;

  for (const row of rows) {
    const contest = row.data as unknown as FinalsContest;
    if (!awaitingFinal(contest, now)) continue;

    // Is every game over? Read each scoreboard once per run.
    let over = true;
    for (const lookup of lookups(gamesToLookUp(contest, now))) {
      if (!finished.has(lookup.url)) {
        if (calls >= FINALS_CALLS) return told;
        calls += 1;
        try {
          const response = await fetch(lookup.url);
          const body = response.ok ? await response.json() : null;
          finished.set(lookup.url, lookup.sport === 'mlb' ? finishedOnMlb(body) : finishedOnEspn(body));
        } catch {
          finished.set(lookup.url, new Set());
        }
      }
      const done = finished.get(lookup.url) ?? new Set<string>();
      if (!lookup.ids.every((id) => done.has(id))) over = false;
    }
    if (!over) continue;
    if (calls + 3 > FINALS_CALLS) return told;

    // Claim it, so it is only ever said once.
    calls += 1;
    try {
      await patchDoc(`contests/${row.id}`, [[['finalNoticeAt'], new Date(now).toISOString()]], row.updateTime);
    } catch (error) {
      if (error instanceof PreconditionFailed) continue;
      throw error;
    }
    calls += 1;
    const standings = await listDocs(`contests/${row.id}/standings`);
    const entered = new Set(standings.filter((s) => s.data.submitted === true).map((s) => s.id));
    if (entered.size === 0) continue;
    if (!people) {
      calls += 1;
      people = ((await getDoc('config/people')).data.people ?? {}) as Record<string, { uid?: string; deviceIds?: string[] }>;
    }
    const to = keysForUids(people, entered);
    if (to.length === 0) continue;
    calls += 1;
    await patchDoc('config/push-outbox', [
      [
        ['pending', `final-${row.id}`],
        {
          to,
          kind: 'result',
          ...finalMessage(String((contest as { name?: string }).name ?? 'Your contest')),
          url: `contest/${row.id}?go=board`,
          // The same tag as the result itself, which replaces it on the lock screen.
          tag: `result-${row.id}`,
          createdAt: new Date(now).toISOString(),
        },
      ],
    ]);
    told += 1;
  }
  return told;
}
