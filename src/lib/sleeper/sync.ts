import type { Contest, ContestPlayer, FeedPlay, Sport } from '../../types';
import { fetchSleeperPlays, fetchSleeperState, type SleeperPlay, type SleeperState } from './client';
import { resolveSleeperIds } from './bridge';
import { readPlays } from './feed';

/**
 * Fetching the play feed for a contest.
 *
 * Sleeper serves plays a whole week at a time — there is no per-game filter
 * (passing `game_id` is accepted and then ignored) — so one request can be a
 * couple of megabytes for football and over ten for basketball. Two things keep
 * that in proportion:
 *
 *  - Only the client that claimed the sync round calls this, and it writes the
 *    result to the contest, so everybody else reads a few hundred plays out of
 *    Firestore instead of hitting Sleeper at all.
 *  - A week of one sport is fetched once and shared, so a slate spanning two
 *    sports costs two requests rather than one per contest.
 */

const PLAYS_TTL_MS = 20_000;
const STATE_TTL_MS = 10 * 60_000;

interface Cached<T> {
  at: number;
  value: T;
}

const playCache = new Map<string, Cached<SleeperPlay[]>>();
const stateCache = new Map<Sport, Cached<SleeperState | null>>();

async function currentState(sport: Sport, signal?: AbortSignal): Promise<SleeperState | null> {
  const hit = stateCache.get(sport);
  if (hit && Date.now() - hit.at < STATE_TTL_MS) return hit.value;
  const value = await fetchSleeperState(sport, signal);
  stateCache.set(sport, { at: Date.now(), value });
  return value;
}

async function weekPlays(sport: Sport, state: SleeperState, signal?: AbortSignal): Promise<SleeperPlay[]> {
  const key = `${sport}|${state.season}|${state.season_type}|${state.week}`;
  const hit = playCache.get(key);
  if (hit && Date.now() - hit.at < PLAYS_TTL_MS) return hit.value;
  const value = await fetchSleeperPlays(sport, state, signal);
  playCache.set(key, { at: Date.now(), value });
  // One week of one sport is all that is worth holding on to.
  for (const other of playCache.keys()) if (other !== key && other.startsWith(`${sport}|`)) playCache.delete(other);
  return value;
}

/** Which sports this contest actually needs plays for. */
function sportsInPlay(contest: Contest): Sport[] {
  const out = new Set<Sport>();
  for (const game of contest.games) {
    // A game that has not started has no plays, and a final one has them all
    // already; both are still read, because a round can be the first after a
    // game ended and that game's last plays would otherwise never arrive.
    if (game.state === 'pre') continue;
    out.add(game.sport);
  }
  return [...out];
}

/**
 * The plays for one contest, across every sport it spans.
 *
 * Never throws: a feed that is down should cost the narration, not the scoring
 * round it rides along with.
 */
export async function fetchPlayFeed(
  contest: Contest,
  pool: ContestPlayer[],
  signal?: AbortSignal,
): Promise<FeedPlay[]> {
  const sports = sportsInPlay(contest);
  if (sports.length === 0) return [];

  const rows: FeedPlay[] = [];
  for (const sport of sports) {
    try {
      const state = await currentState(sport, signal);
      if (!state) continue;
      const [plays, bySleeperId] = await Promise.all([
        weekPlays(sport, state, signal),
        resolveSleeperIds(sport, pool, { signal }),
      ]);
      if (bySleeperId.size === 0 && plays.length > 0) {
        // Nothing in this pool could be matched, so there is nothing to show.
        continue;
      }
      rows.push(
        ...readPlays(plays, {
          sport,
          players: pool.filter((player) => player.sport === sport),
          games: contest.games.filter((game) => game.sport === sport),
          scoring: contest.scoring,
          normalization: contest.normalization,
          bySleeperId,
        }),
      );
    } catch {
      // Try the next sport; a single bad feed is not a failed round.
    }
  }
  return rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
