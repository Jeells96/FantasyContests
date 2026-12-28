/**
 * Finding rostered players ruled out before their game, and who to tell.
 *
 * Pure: the notification worker does the fetching and calls these, and the
 * checks test them directly.
 */
import { inSubWindow, QUESTION_WINDOW_MS, type OutPlayer, type Substitution } from '../engine/substitution';

interface Team {
  id: string | number;
}
export interface OutsGame {
  id: string;
  sport: string;
  startTime: string;
  state: string;
  home: Team;
  away: Team;
}

/**
 * ESPN team rosters, by sport. Each player on one carries his injury status.
 * (ESPN's separate injury API refuses requests from the worker's network, so
 * the roster it does serve is the source.) MLB players use other ids and are
 * not covered.
 */
export const ROSTER_PATHS: Record<string, string> = {
  nba: 'basketball/nba',
  nfl: 'football/nfl',
  ncaaf: 'football/college-football',
};

export function rosterUrl(sport: string, teamId: string | number): string {
  return `https://site.api.espn.com/apis/site/v2/sports/${ROSTER_PATHS[sport]}/teams/${teamId}/roster`;
}

/**
 * Everyone on a team roster with an injury, by athlete id. Basketball lists
 * players directly; football groups them (offense, defense, ...).
 */
export function injuriesFromRoster(json: unknown): Map<string, { status: string; name?: string }> {
  const out = new Map<string, { status: string; name?: string }>();
  const groups = ((json as { athletes?: unknown[] } | null)?.athletes ?? []) as Record<string, unknown>[];
  const players = groups.flatMap((entry) => (Array.isArray(entry?.items) ? (entry.items as Record<string, unknown>[]) : [entry]));
  for (const player of players) {
    const injuries = (player?.injuries ?? []) as { status?: string }[];
    const status = injuries[0]?.status;
    if (!player?.id || !status) continue;
    out.set(String(player.id), { status: String(status), ...(player.displayName ? { name: String(player.displayName) } : {}) });
  }
  return out;
}

/**
 * Which teams to look at this run: every team in an open game, least recently
 * checked first, skipping any checked in the last few minutes.
 */
export function teamsToCheck(
  open: OutsGame[],
  checkedAt: Record<string, string> | undefined,
  now: number,
): { key: string; teamId: string; game: OutsGame }[] {
  return open
    .flatMap((game) => [game.home, game.away].map((team) => ({ key: `${game.sport}-${team.id}`, teamId: String(team.id), game })))
    .filter((team) => {
      // Every few minutes once a ruling-out could open a swap; a quarter hour
      // before that, when only a questionable tag is at stake. Each look reads
      // every entry from Firebase, so the further-out checks are kept sparse.
      const recent = inSubWindow(team.game as never, now) ? 4 * 60_000 : 15 * 60_000;
      const at = Date.parse(checkedAt?.[team.key] ?? '');
      return !Number.isFinite(at) || now - at >= recent;
    })
    .sort((a, b) => (checkedAt?.[a.key] ?? '').localeCompare(checkedAt?.[b.key] ?? ''));
}

export interface Roster {
  /** Player ids that count now: the entry, with anyone already swapped out replaced. */
  pids: Set<string>;
  /** What was paid for each, from the entry's snapshot at submission. */
  salary: Record<string, number>;
}

export function rosterOf(
  lineup: { playerId: string }[],
  subs: Record<string, Substitution> | undefined,
  snapshot: Record<string, { salary?: number }> | undefined,
): Roster {
  const pids = new Set(lineup.map((line) => String(line.playerId)));
  for (const sub of Object.values(subs ?? {})) {
    if (pids.has(sub.out)) {
      pids.delete(sub.out);
      pids.add(sub.in);
    }
  }
  const salary = Object.fromEntries(Object.entries(snapshot ?? {}).map(([id, value]) => [id, Number(value?.salary ?? 0)]));
  return { pids, salary };
}

/** "4683021-g401910175" → the person and the game; a bare id has no game of its own. */
export function splitPlayerId(pid: string): { athlete: string; gameId?: string } {
  const match = /^(.+)-g(.+)$/.exec(pid);
  return match ? { athlete: match[1], gameId: match[2] } : { athlete: pid };
}

/** Games whose swap window is open now, in sports with an injury list. */
export function windowGames(games: OutsGame[], now: number): OutsGame[] {
  return games.filter((game) => ROSTER_PATHS[game.sport] && inSubWindow(game as never, now));
}

/**
 * Which contest game a rostered player's listing is for. A player in several
 * games has the game in his id; otherwise his listing is for his team's first
 * game in the contest (that is how the pool names them).
 */
export function gameForListing(pid: string, teamId: string, sport: string, games: OutsGame[]): string | undefined {
  const { gameId } = splitPlayerId(pid);
  if (gameId) return gameId;
  return games
    .filter((game) => game.sport === sport && (String(game.home.id) === teamId || String(game.away.id) === teamId))
    .sort((a, b) => a.startTime.localeCompare(b.startTime))[0]?.id;
}

export interface OutNotice {
  uid: string;
  pid: string;
  out: OutPlayer;
  salary?: number;
}

/** Everyone holding an out player whose swap is still open, not yet told. */
export function outNoticesDue(
  rosters: Map<string, Roster>,
  outs: Record<string, OutPlayer>,
  games: OutsGame[],
  told: Record<string, unknown>,
  now: number,
): OutNotice[] {
  const due: OutNotice[] = [];
  for (const [uid, roster] of rosters) {
    for (const pid of roster.pids) {
      const out = outs[pid];
      if (!out) continue;
      const game = games.find((entry) => entry.id === out.gameId);
      if (!game || !inSubWindow(game as never, now)) continue;
      if (told[`${uid}|${pid}`]) continue;
      due.push({ uid, pid, out, salary: roster.salary[pid] || undefined });
    }
  }
  return due;
}

export function outMessage(contestName: string, out: OutPlayer, salary?: number): { title: string; body: string } {
  const money = salary ? ` — up to $${salary.toLocaleString('en-US')}` : '';
  return {
    title: `${out.name ?? 'A player of yours'} is out`,
    body: `Pick a replacement in ${contestName} before his game starts${money}.`,
  };
}

/** Games close enough that a questionable tag matters: their backup can be picked now. */
export function questionWindowGames(games: OutsGame[], now: number): OutsGame[] {
  return games.filter((game) => {
    if (!ROSTER_PATHS[game.sport] || game.state !== 'pre') return false;
    const start = Date.parse(game.startTime);
    return Number.isFinite(start) && now < start && start - now <= QUESTION_WINDOW_MS;
  });
}

/** Everyone holding a doubtful player with no backup for him yet, not yet told. */
export function questionNoticesDue(
  rosters: Map<string, Roster>,
  questionable: Record<string, OutPlayer>,
  backedUp: Map<string, Set<string>>,
  told: Record<string, unknown>,
  now: number,
  games: OutsGame[],
): OutNotice[] {
  const due: OutNotice[] = [];
  for (const [uid, roster] of rosters) {
    for (const pid of roster.pids) {
      const doubt = questionable[pid];
      if (!doubt || backedUp.get(uid)?.has(pid) || told[`${uid}|${pid}`]) continue;
      const game = games.find((entry) => entry.id === doubt.gameId);
      if (!game || Date.parse(game.startTime) <= now) continue;
      due.push({ uid, pid, out: doubt, salary: roster.salary[pid] || undefined });
    }
  }
  return due;
}

export function questionMessage(contestName: string, doubt: OutPlayer): { title: string; body: string } {
  return {
    title: `${doubt.name ?? 'A player of yours'} is ${doubt.status.toLowerCase()}`,
    body: `Pick a backup in ${contestName}. If he's ruled out before his game, your backup comes in automatically.`,
  };
}
