import { claimFinalResult, getEntries, getPool, getStandings } from '../db';
import { notifyPeople } from '../push/notify';
import { loadPeople } from '../people';
import { buildLeaderboard, toResults } from './leaderboard';
import { resultMessages, settle, settlementKeys } from './settlement';
import type { Contest, ContestPlayer } from '../../types';

/**
 * Finish a contest: record who won and who owes whom, and tell everyone.
 *
 * Every way a contest can end goes through here — the last game finishing,
 * the admin's live page, the owner's Finalize button — so each one records the
 * same result and the same money, and the announcement is made exactly once
 * (claimFinalResult decides who gets to make it).
 *
 * Never throws: the contest is over either way, and a failure to announce it
 * is not worth breaking the screen that noticed.
 */
export async function finishContest(contest: Contest, players?: ContestPlayer[]): Promise<boolean> {
  try {
    const [entries, standings, pool] = await Promise.all([
      getEntries(contest.id),
      getStandings(contest.id),
      players ? Promise.resolve(players) : getPool(contest.id),
    ]);
    if (standings.length === 0) return false;
    const rows = buildLeaderboard({
      contest,
      standings,
      entries,
      players: new Map(pool.map((player) => [player.id, player])),
      selfUid: null,
      locked: true,
    });
    const wagerIn = new Map(standings.map((standing) => [standing.uid, standing.wagerIn === true]));
    const settlement = contest.wager ? settle(rows, (uid) => wagerIn.get(uid) === true, contest.wager.amount) : null;

    const claimed = await claimFinalResult(contest.id, {
      results: toResults(rows),
      settlement,
      settlementKeys: settlement ? settlementKeys(settlement) : [],
    });
    if (!claimed) return false;

    // A Venmo contest whose winner has no username yet: tell them to add one.
    const winnerNeedsVenmo = Boolean(
      contest.venmo && settlement && !(await loadPeople().catch(() => ({})) as Record<string, { venmo?: string }>)[settlement.winner.key]?.venmo,
    );
    for (const message of resultMessages(contest.name, rows, settlement)) {
      const winnerWithoutVenmo = winnerNeedsVenmo && message.to === settlement?.winner.key;
      // In a Venmo contest, whoever owes goes straight to the Pay button.
      const owes = Boolean(contest.venmo && settlement?.owing.some((party) => party.key === message.to));
      await notifyPeople(
        [message.to],
        {
          title: message.title,
          body: owes
            ? `${message.body} Tap to pay with Venmo.`
            : winnerWithoutVenmo
              ? `${message.body} Add your Venmo in Bank so they can pay you.`
              : message.body,
          url: owes || winnerWithoutVenmo ? 'me/bank' : `contest/${contest.id}?go=board`,
          tag: `result-${contest.id}`,
        },
        { kind: 'result' },
      );
    }
    return true;
  } catch {
    return false;
  }
}
