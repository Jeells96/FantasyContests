/**
 * "Lines are up": telling entrants a game they could not call yet can be
 * called now.
 *
 * A contest can be made before the betting lines post. Whoever stores a new
 * line — the app while someone has the contest open, or the notification
 * worker on its own schedule — tells everyone who has entered. Only the one
 * write that actually adds the line sends, so nobody hears it twice.
 */

interface LinedGame {
  id: string;
  shortName?: string;
  startTime: string;
  home: { abbreviation: string };
  away: { abbreviation: string };
  spread?: { homeSpread?: number } | null;
}

const lined = (game: LinedGame) => Boolean(game.spread) && Number.isFinite(game.spread?.homeSpread);

/** Games that have a line in `after` but did not in `before`. */
export function newlyLined<T extends LinedGame>(before: T[], after: T[]): T[] {
  const had = new Set(before.filter(lined).map((game) => game.id));
  return after.filter((game) => lined(game) && !had.has(game.id));
}

/** "Tue" — Pacific time, so a late game is not filed under the next day. */
export function gameDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/Los_Angeles' });
}

export function linesMessage(contestName: string, games: LinedGame[]): { title: string; body: string } {
  const names = games.map((game) => `${game.away.abbreviation} @ ${game.home.abbreviation} (${gameDay(game.startTime)})`);
  const list = names.length <= 3 ? names.join(', ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
  return {
    title: games.length === 1 ? 'A line is up' : 'Lines are up',
    body: `${contestName}: ${list}. Make your ${games.length === 1 ? 'pick' : 'picks'}.`,
  };
}

/** Person keys for everyone whose id is among `uids`. */
export function keysForUids(
  people: Record<string, { uid?: string; deviceIds?: string[] } | null | undefined>,
  uids: Set<string>,
): string[] {
  return Object.entries(people)
    .filter(([, person]) => [person?.uid, ...(person?.deviceIds ?? [])].some((id) => id && uids.has(id)))
    .map(([key]) => key)
    .sort();
}
