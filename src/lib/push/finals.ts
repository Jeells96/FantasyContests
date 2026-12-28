/**
 * "Your contest is final": told to everyone in it when its last game ends,
 * whether or not anyone has the app open.
 *
 * The winner is worked out by the app (the first person to open it after the
 * end), which then sends who won and who owes whom. This only says it is over,
 * so nobody has to happen to open the app to find out.
 */

export interface FinalsGame {
  id: string;
  sport: string;
  startTime: string;
  state?: string;
}

export interface FinalsContest {
  name?: string;
  games?: FinalsGame[];
  lastGameStart?: string;
  finalizedAt?: string | null;
  announcedAt?: string | null;
  finalNoticeAt?: string | null;
}

/** No game is over this soon after it starts. */
export const EARLIEST_END_MS = 90 * 60 * 1000;
/** Past this, a game nobody can find a result for is taken to be over. */
export const SURELY_OVER_MS = 8 * 60 * 60 * 1000;
/**
 * Contests that ended longer ago than this are not announced now. Short on
 * purpose: every contest in this span is read on each run, and Firebase's free
 * allowance is shared with the app.
 */
export const TOO_LATE_MS = 12 * 60 * 60 * 1000;

export const ESPN_PATHS: Record<string, string> = {
  nba: 'basketball/nba',
  nfl: 'football/nfl',
  ncaaf: 'football/college-football',
};

/** Whether a contest is one to look at now. */
export function awaitingFinal(contest: FinalsContest, now: number): boolean {
  if (contest.finalizedAt || contest.announcedAt || contest.finalNoticeAt) return false;
  const games = contest.games ?? [];
  if (games.length === 0) return false;
  const last = Math.max(...games.map((game) => Date.parse(game.startTime)).filter(Number.isFinite));
  if (!Number.isFinite(last)) return false;
  return now - last >= EARLIEST_END_MS && now - last <= TOO_LATE_MS;
}

/** The games whose result has to be looked up: not already known to be over. */
export function gamesToLookUp(contest: FinalsContest, now: number): FinalsGame[] {
  return (contest.games ?? []).filter(
    (game) => game.state !== 'post' && now - Date.parse(game.startTime) < SURELY_OVER_MS,
  );
}

/** The day ESPN files a game under: its date in US Eastern time. */
export function espnDate(startTime: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(startTime));
  return parts.replace(/-/g, '');
}

/** One lookup per sport and day (ESPN), and one for all baseball games. */
export function lookups(games: FinalsGame[]): { url: string; sport: string; ids: string[] }[] {
  const byKey = new Map<string, { url: string; sport: string; ids: string[] }>();
  for (const game of games) {
    let key: string;
    let url: string;
    if (game.sport === 'mlb') {
      key = 'mlb';
      url = '';
    } else if (ESPN_PATHS[game.sport]) {
      const day = espnDate(game.startTime);
      key = `${game.sport}-${day}`;
      url = `https://site.api.espn.com/apis/site/v2/sports/${ESPN_PATHS[game.sport]}/scoreboard?dates=${day}&limit=300`;
    } else {
      continue;
    }
    const entry = byKey.get(key) ?? { url, sport: game.sport, ids: [] };
    entry.ids.push(game.id);
    byKey.set(key, entry);
  }
  return [...byKey.values()].map((entry) =>
    entry.sport === 'mlb'
      ? { ...entry, url: `https://statsapi.mlb.com/api/v1/schedule?sportId=1&gamePks=${entry.ids.join(',')}` }
      : entry,
  );
}

/** Game ids an ESPN scoreboard reports as finished. */
export function finishedOnEspn(scoreboard: unknown): Set<string> {
  const events = ((scoreboard as { events?: unknown[] })?.events ?? []) as Record<string, any>[];
  const done = new Set<string>();
  for (const event of events) {
    const type = event?.competitions?.[0]?.status?.type ?? event?.status?.type;
    if (type?.completed === true || type?.state === 'post') done.add(String(event.id));
  }
  return done;
}

/** Game ids MLB's schedule reports as finished. */
export function finishedOnMlb(schedule: unknown): Set<string> {
  const dates = ((schedule as { dates?: unknown[] })?.dates ?? []) as Record<string, any>[];
  const done = new Set<string>();
  for (const day of dates) {
    for (const game of (day?.games ?? []) as Record<string, any>[]) {
      if (game?.status?.abstractGameState === 'Final') done.add(String(game.gamePk));
    }
  }
  return done;
}

export function finalMessage(name: string): { title: string; body: string } {
  return { title: `${name} is final`, body: 'Tap to see who won.' };
}
