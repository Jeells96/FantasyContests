/**
 * Swapping out a player who has been ruled out.
 *
 * In the two hours before a player's game, if he is ruled out, whoever rostered
 * him may swap him for someone else whose game has not started. There is no
 * extra money: the replacement can cost at most what was paid for the player
 * going out. This works after the contest locks, which is the point of it —
 * before lock the whole lineup can still be changed anyway.
 *
 * The notification worker finds the outs and records them on the contest; the
 * swap itself is stored on the entrant's public standing; and the leaderboard
 * applies only swaps that follow these rules, so nothing written by hand can
 * score more than the rules allow.
 */
import type { ContestGame, ContestPlayer, LineupSelection, RosterSlot } from '../../types';
import { isEligible } from './roster';

/** How long before a game a ruling-out opens the swap. */
export const SUB_WINDOW_MS = 2 * 60 * 60 * 1000;

export interface OutPlayer {
  /** As the injury report said it: "Out". */
  status: string;
  name?: string;
  gameId?: string;
  /** When it was found. */
  at: string;
}

export interface Substitution {
  /** The player ruled out. */
  out: string;
  /** Who replaces him. */
  in: string;
  at: string;
}

type GameIndex = Map<string, ContestGame>;

export function gameIndex(games: ContestGame[]): GameIndex {
  return new Map(games.map((game) => [`${game.sport}:${game.id}`, game]));
}

export function gameOf(player: Pick<ContestPlayer, 'sport' | 'gameId'>, games: GameIndex): ContestGame | undefined {
  return games.get(`${player.sport}:${player.gameId}`);
}

/** The game is still to come. */
function notStarted(game: ContestGame | undefined, at: number): boolean {
  if (!game) return false;
  const start = Date.parse(game.startTime);
  return game.state === 'pre' && Number.isFinite(start) && at < start;
}

/** Inside the two hours before this game, and it has not started. */
export function inSubWindow(game: ContestGame | undefined, now: number): boolean {
  if (!notStarted(game, now)) return false;
  return Date.parse(game!.startTime) - now <= SUB_WINDOW_MS;
}

/** The ruling-out statuses that open a swap. */
export function isRuledOut(status: string | undefined): boolean {
  return /^(out|injured reserve|suspension|suspended)$/i.test(String(status ?? '').trim());
}

/**
 * Whether a swap follows the rules. `taken` is everyone else in the lineup,
 * since nobody can be rostered twice.
 */
export function validSwap(
  sub: Substitution,
  slot: RosterSlot | undefined,
  ctx: {
    outs: Record<string, OutPlayer>;
    players: Map<string, ContestPlayer>;
    games: GameIndex;
    taken: Set<string>;
  },
): boolean {
  if (!slot || !ctx.outs[sub.out]) return false;
  const going = ctx.players.get(sub.out);
  const coming = ctx.players.get(sub.in);
  if (!going || !coming || coming.id === going.id) return false;
  if (ctx.taken.has(coming.id)) return false;
  if (!isEligible(coming, slot)) return false;
  if (coming.salary > going.salary) return false;
  const at = Date.parse(sub.at);
  if (!Number.isFinite(at)) return false;
  // Made before either player's game started.
  return startsAfter(gameOf(going, ctx.games), at) && startsAfter(gameOf(coming, ctx.games), at);
}

function startsAfter(game: ContestGame | undefined, at: number): boolean {
  if (!game) return false;
  const start = Date.parse(game.startTime);
  return Number.isFinite(start) && at < start;
}

/**
 * The lineup that counts: the entry with every valid swap applied. Returns the
 * slots that were swapped and who left them, for showing.
 */
export function applySubs(
  lineup: LineupSelection[],
  subs: Record<string, Substitution> | undefined,
  ctx: {
    outs: Record<string, OutPlayer> | undefined;
    players: Map<string, ContestPlayer>;
    games: ContestGame[];
    slots: RosterSlot[];
  },
): { lineup: LineupSelection[]; replaced: Map<string, string> } {
  const replaced = new Map<string, string>();
  if (!subs || !ctx.outs || Object.keys(subs).length === 0) return { lineup, replaced };
  const games = gameIndex(ctx.games);
  const slotById = new Map(ctx.slots.map((slot) => [slot.id, slot]));
  let current = [...lineup];
  for (const [slotId, sub] of Object.entries(subs)) {
    const line = current.find((entry) => entry.slotId === slotId);
    if (!line || line.playerId !== sub.out) continue;
    const taken = new Set(current.filter((entry) => entry.slotId !== slotId).map((entry) => entry.playerId));
    if (!validSwap(sub, slotById.get(slotId), { outs: ctx.outs, players: ctx.players, games, taken })) continue;
    current = current.map((entry) => (entry.slotId === slotId ? { ...entry, playerId: sub.in } : entry));
    replaced.set(slotId, sub.out);
  }
  return { lineup: current, replaced };
}

/** Players in this lineup ruled out whose swap is open now. */
export function swapsOpen(
  lineup: LineupSelection[],
  ctx: { outs: Record<string, OutPlayer> | undefined; players: Map<string, ContestPlayer>; games: ContestGame[]; now: number },
): LineupSelection[] {
  if (!ctx.outs) return [];
  const games = gameIndex(ctx.games);
  return lineup.filter((line) => {
    const player = ctx.players.get(line.playerId);
    return Boolean(player && ctx.outs?.[line.playerId] && notStarted(gameOf(player, games), ctx.now));
  });
}

/** Who can come in for `going` in this slot right now, best projection first. */
export function swapCandidates(
  going: ContestPlayer,
  slot: RosterSlot,
  ctx: { players: ContestPlayer[]; games: ContestGame[]; taken: Set<string>; outs?: Record<string, OutPlayer>; now: number },
): ContestPlayer[] {
  const games = gameIndex(ctx.games);
  return ctx.players
    .filter((player) => player.id !== going.id && !ctx.taken.has(player.id))
    .filter((player) => !ctx.outs?.[player.id])
    .filter((player) => player.salary <= going.salary)
    .filter((player) => isEligible(player, slot))
    .filter((player) => notStarted(gameOf(player, games), ctx.now))
    .sort((a, b) => (b.projection?.normalized ?? 0) - (a.projection?.normalized ?? 0));
}

/* ------------------------------------------------------------- backups --- */

/** How long before a game a questionable tag is looked for and shown. */
export const QUESTION_WINDOW_MS = 6 * 60 * 60 * 1000;

/** Statuses that leave a player's game in doubt. ESPN marks NBA ones "Day-To-Day". */
export function isQuestionable(status: string | undefined): boolean {
  return /^(questionable|doubtful|day-to-day|game ?time decision)$/i.test(String(status ?? '').trim());
}

/** A backup chosen for a doubtful player: comes in if he is ruled out. */
export interface Backup {
  /** The player in doubt. */
  for: string;
  /** Who comes in if he is ruled out. */
  in: string;
  at: string;
}

/**
 * Backups whose player was ruled out become swaps, timed to when he was ruled
 * out, so they follow exactly the swap rules. A swap made by hand for that slot
 * wins over the backup.
 */
export function withBackups(
  subs: Record<string, Substitution> | undefined,
  backups: Record<string, Backup> | undefined,
  outs: Record<string, OutPlayer> | undefined,
): Record<string, Substitution> | undefined {
  if (!backups || !outs) return subs;
  const merged: Record<string, Substitution> = { ...(subs ?? {}) };
  for (const [slotId, backup] of Object.entries(backups)) {
    const out = outs[backup.for];
    if (!out || merged[slotId]) continue;
    // Chosen before he was ruled out, or it is just a swap made late.
    const at = Date.parse(backup.at) <= Date.parse(out.at) ? out.at : backup.at;
    merged[slotId] = { out: backup.for, in: backup.in, at };
  }
  return merged;
}

/** Players in this lineup whose game is in doubt and has not started. */
export function doubtfulInLineup(
  lineup: LineupSelection[],
  ctx: {
    questionable: Record<string, OutPlayer> | undefined;
    outs: Record<string, OutPlayer> | undefined;
    players: Map<string, ContestPlayer>;
    games: ContestGame[];
    now: number;
  },
): LineupSelection[] {
  if (!ctx.questionable) return [];
  const games = gameIndex(ctx.games);
  return lineup.filter((line) => {
    const player = ctx.players.get(line.playerId);
    return Boolean(
      player &&
        ctx.questionable?.[line.playerId] &&
        !ctx.outs?.[line.playerId] &&
        notStarted(gameOf(player, games), ctx.now),
    );
  });
}

/**
 * Who can back up `doubtful`: what a swap would allow, and only players whose
 * game starts no earlier than his, so the backup is still free to come in when
 * he is ruled out.
 */
export function backupCandidates(
  doubtful: ContestPlayer,
  slot: RosterSlot,
  ctx: { players: ContestPlayer[]; games: ContestGame[]; taken: Set<string>; outs?: Record<string, OutPlayer>; questionable?: Record<string, OutPlayer>; now: number },
): ContestPlayer[] {
  const games = gameIndex(ctx.games);
  const his = Date.parse(gameOf(doubtful, games)?.startTime ?? '');
  return swapCandidates(doubtful, slot, ctx)
    .filter((player) => !ctx.questionable?.[player.id])
    .filter((player) => {
      const start = Date.parse(gameOf(player, games)?.startTime ?? '');
      return Number.isFinite(start) && (!Number.isFinite(his) || start >= his);
    });
}
