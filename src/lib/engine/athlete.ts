/**
 * One person, several games.
 *
 * A contest can include the same team more than once — four Blazers games in
 * a week — so the same player appears once per game. Each appearance is its
 * own pool entry with its own id and its own price, and acts as a separate
 * player: a lineup can hold the same person for more than one of their games.
 */

interface Listed {
  id: string;
  athleteId?: string;
  gameId: string;
}

/** The provider's id for the person: what live stats and plays are keyed by. */
export function athleteOf(player: Pick<Listed, 'id' | 'athleteId'>): string {
  return player.athleteId ?? player.id;
}

/**
 * Give every appearance of a multi-game player an id of its own.
 *
 * Players in one game keep their id unchanged, so nothing about an ordinary
 * contest moves. The first game keeps the bare id, which keeps entries made
 * before this existed pointing at a real player.
 */
export function splitMultiGame<T extends Listed>(players: T[], gameOrder?: string[]): T[] {
  const count = new Map<string, number>();
  for (const player of players) count.set(athleteOf(player), (count.get(athleteOf(player)) ?? 0) + 1);
  const rank = (gameId: string) => {
    const index = gameOrder ? gameOrder.indexOf(gameId) : -1;
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  const firstGame = new Map<string, string>();
  for (const player of [...players].sort((a, b) => rank(a.gameId) - rank(b.gameId))) {
    const athlete = athleteOf(player);
    if ((count.get(athlete) ?? 0) > 1 && !firstGame.has(athlete)) firstGame.set(athlete, player.gameId);
  }
  return players.map((player) => {
    const athlete = athleteOf(player);
    if ((count.get(athlete) ?? 0) < 2) return player;
    const id = firstGame.get(athlete) === player.gameId ? athlete : `${athlete}-g${player.gameId}`;
    return { ...player, id, athleteId: athlete };
  });
}
