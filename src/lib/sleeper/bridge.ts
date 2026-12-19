import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import type { ContestPlayer, Sport } from '../../types';
import { SEARCH_BATCH, searchSleeperPlayers, type SleeperPlayer } from './client';
import { nameKey } from './feed';

/**
 * Matching this contest's players to Sleeper's.
 *
 * The two feeds do not share ids. Sleeper publishes cross-reference ids, but
 * `espn_id` is filled in for only about half of NFL players and for none at all
 * in college football, basketball or baseball, so there is no join to make.
 * Names are what is left.
 *
 * The full player dump would settle it outright, but it is 16-21MB per sport —
 * not something to hand a phone on every visit. `search_players` takes a name
 * and returns a handful of rows, and GraphQL aliases let twenty lookups share
 * one request, so a whole pool resolves in a few round trips. Resolutions are
 * then cached in Firestore under `config/`, which the open rules already cover,
 * so each player is looked up once for everyone rather than once per device.
 */

const CONFIG = 'config';
const docName = (sport: Sport): string => `sleeper-ids-${sport}`;

/** our player id -> Sleeper player id, or '' for "looked for, not found". */
type IdMap = Record<string, string>;

const memory = new Map<Sport, IdMap>();

function cacheKey(sport: Sport): string {
  return `fantasycontests.sleeper.${sport}.v1`;
}

function readLocal(sport: Sport): IdMap {
  try {
    const raw = localStorage.getItem(cacheKey(sport));
    return raw ? (JSON.parse(raw) as IdMap) : {};
  } catch {
    return {};
  }
}

function writeLocal(sport: Sport, map: IdMap): void {
  try {
    localStorage.setItem(cacheKey(sport), JSON.stringify(map));
  } catch {
    // A full or blocked store is not worth failing a sync over.
  }
}

async function readShared(sport: Sport): Promise<IdMap> {
  try {
    const snapshot = await getDoc(doc(db, CONFIG, docName(sport)));
    const data = snapshot.exists() ? (snapshot.data() as { ids?: IdMap }) : undefined;
    return data?.ids ?? {};
  } catch {
    return {};
  }
}

async function writeShared(sport: Sport, additions: IdMap): Promise<void> {
  if (Object.keys(additions).length === 0) return;
  try {
    await setDoc(doc(db, CONFIG, docName(sport)), { ids: additions }, { merge: true });
  } catch {
    // The local cache still holds it; the next device will look it up again.
  }
}

/**
 * Pick the Sleeper player a search result is actually about.
 *
 * Team is the strong signal and position is the tie-breaker. A name that comes
 * back on the wrong team is rejected outright rather than guessed at, because a
 * wrong binding would put somebody else's plays in your feed — exactly the
 * class of error this whole change exists to remove.
 */
function pick(candidates: SleeperPlayer[], player: ContestPlayer): SleeperPlayer | undefined {
  const wanted = nameKey(player.name);
  const named = candidates.filter(
    (candidate) => nameKey(`${candidate.first_name ?? ''} ${candidate.last_name ?? ''}`) === wanted,
  );
  if (named.length === 0) return undefined;
  if (named.length === 1) return named[0];
  const team = named.filter((candidate) => candidate.team && sameTeam(candidate.team, player.teamAbbr));
  if (team.length === 1) return team[0];
  const scoped = team.length > 0 ? team : named;
  const byPosition = scoped.filter((candidate) => candidate.position === player.position);
  if (byPosition.length === 1) return byPosition[0];
  // Still ambiguous: refuse rather than attribute plays to the wrong person.
  return undefined;
}

function sameTeam(a: string, b: string): boolean {
  return a.toUpperCase() === b.toUpperCase();
}

/**
 * Resolve every player in the pool, using the caches first.
 *
 * Players already looked up — including ones that were not found — are not
 * asked about again, so a pool costs a handful of requests once and nothing
 * afterwards.
 */
export async function resolveSleeperIds(
  sport: Sport,
  players: ContestPlayer[],
  options: { signal?: AbortSignal; shared?: boolean } = {},
): Promise<Map<string, string>> {
  const pool = players.filter((player) => player.sport === sport && !player.isTeamUnit);
  if (pool.length === 0) return new Map();

  let known = memory.get(sport);
  if (!known) {
    const local = readLocal(sport);
    const shared = options.shared === false ? {} : await readShared(sport);
    known = { ...shared, ...local };
    memory.set(sport, known);
  }

  const missing = pool.filter((player) => known[player.id] === undefined);
  const found: IdMap = {};
  for (let index = 0; index < missing.length; index += SEARCH_BATCH) {
    const batch = missing.slice(index, index + SEARCH_BATCH);
    try {
      const results = await searchSleeperPlayers(
        sport,
        batch.map((player) => player.name),
        options.signal,
      );
      for (const player of batch) {
        const chosen = pick(results.get(player.name) ?? [], player);
        // '' records "asked, no match", so it is not asked again every poll.
        found[player.id] = chosen ? chosen.player_id : '';
      }
    } catch {
      // A failed batch is left unresolved so the next round retries it.
      break;
    }
  }

  if (Object.keys(found).length > 0) {
    Object.assign(known, found);
    memory.set(sport, known);
    writeLocal(sport, known);
    if (options.shared !== false) void writeShared(sport, found);
  }

  // Sleeper id -> our player id, which is the direction the feed reads.
  const out = new Map<string, string>();
  for (const player of pool) {
    const sleeperId = known[player.id];
    if (sleeperId) out.set(sleeperId, player.id);
  }
  return out;
}

/** How many of the pool have been matched, for the feed's own diagnostics. */
export function matchedCount(sport: Sport, players: ContestPlayer[]): number {
  const known = memory.get(sport);
  if (!known) return 0;
  return players.filter((player) => player.sport === sport && known[player.id]).length;
}
