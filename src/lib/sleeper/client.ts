import type { Sport } from '../../types';

/**
 * Sleeper's public GraphQL endpoint.
 *
 * This is the same source the Fantasy Football site reads, and it is the whole
 * reason this feed can be trusted: it serves real plays. Each one arrives with
 * its own description, timestamp, clock and per-player stat line, so nothing
 * has to be inferred from a moving box-score total. The old log diffed season
 * totals between polls and then guessed which play explained the change, which
 * is how it came to credit a score to a team that did not have the ball.
 */
const GRAPHQL = 'https://sleeper.com/graphql';

/** Sleeper's name for each of our sports. College football is "cfb" there. */
const SLEEPER_SPORT: Record<Sport, string> = {
  nfl: 'nfl',
  ncaaf: 'cfb',
  mlb: 'mlb',
  nba: 'nba',
};

export function sleeperSport(sport: Sport): string {
  return SLEEPER_SPORT[sport];
}

export interface SleeperPlayStat {
  player_id: string;
  stats: Record<string, number> | null;
}

export interface SleeperPlay {
  play_id: string;
  game_id: string | null;
  time: number | null;
  metadata: Record<string, unknown> | null;
  play_stats: SleeperPlayStat[] | null;
}

export interface SleeperPlayer {
  player_id: string;
  first_name: string | null;
  last_name: string | null;
  team: string | null;
  position: string | null;
}

async function graphql<T>(query: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(GRAPHQL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
    signal,
  });
  if (!response.ok) throw new Error(`Sleeper HTTP ${response.status}`);
  const body = (await response.json()) as { data?: T; errors?: { message: string }[] };
  if (body.errors?.length) throw new Error(`Sleeper: ${body.errors[0].message}`);
  if (!body.data) throw new Error('Sleeper returned no data');
  return body.data;
}

/** Sleeper's own idea of the current week, which is what plays are keyed by. */
export interface SleeperState {
  season: string;
  season_type: string;
  week: number;
}

export async function fetchSleeperState(sport: Sport, signal?: AbortSignal): Promise<SleeperState | null> {
  const response = await fetch(`https://api.sleeper.app/v1/state/${sleeperSport(sport)}`, { signal });
  if (!response.ok) return null;
  const body = (await response.json()) as SleeperState | null;
  if (!body || !body.season) return null;
  return body;
}

/**
 * Every play Sleeper has for one week of one sport.
 *
 * There is no per-game query, so a whole week comes back at once — around 2MB
 * for an NFL week and more for NBA. Callers cache it and poll on a timer
 * rather than calling this per render.
 */
export async function fetchSleeperPlays(
  sport: Sport,
  state: SleeperState,
  signal?: AbortSignal,
): Promise<SleeperPlay[]> {
  const data = await graphql<{ plays: SleeperPlay[] | null }>(
    `{plays(sport:"${sleeperSport(sport)}",season:"${state.season}",` +
      `season_type:"${state.season_type}",week:${state.week})` +
      `{play_id game_id time metadata play_stats{player_id stats}}}`,
    signal,
  );
  return data.plays ?? [];
}

/**
 * Resolve names to Sleeper ids, several at a time.
 *
 * The full player dump is 16-21MB per sport, which is not something to hand a
 * phone. `search_players` takes a name prefix and returns a handful of rows,
 * and GraphQL aliases let many lookups share one request — so a whole contest
 * pool resolves in a few round trips instead of hundreds.
 */
export async function searchSleeperPlayers(
  sport: Sport,
  names: string[],
  signal?: AbortSignal,
): Promise<Map<string, SleeperPlayer[]>> {
  if (names.length === 0) return new Map();
  const fields = 'player_id first_name last_name team position';
  const parts = names.map(
    (name, index) => `a${index}: search_players(sport:"${sleeperSport(sport)}",prefix:${JSON.stringify(name)}){${fields}}`,
  );
  const data = await graphql<Record<string, SleeperPlayer[] | null>>(`{${parts.join(' ')}}`, signal);
  const out = new Map<string, SleeperPlayer[]>();
  names.forEach((name, index) => {
    out.set(name, data[`a${index}`] ?? []);
  });
  return out;
}

/** How many name lookups to put in one request. */
export const SEARCH_BATCH = 20;
