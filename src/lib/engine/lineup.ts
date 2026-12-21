import type { Contest, ContestGame, ContestPlayer, LineupSelection, RosterSlot } from '../../types';
import { isEligible } from './roster';
import { captainEnabled, captainMultiplier, effectiveSalary } from './captain';
import { hasSpread } from './spread';

export interface LineupValidation {
  valid: boolean;
  errors: string[];
  /** Includes the captain premium. */
  salaryUsed: number;
  filledSlots: number;
  totalSlots: number;
  captainPlayerId: string | null;
}

export interface CaptainRules {
  enabled: boolean;
  multiplier: number;
}

/**
 * Validate a lineup against the contest's own rules.
 *
 * Every roster spot must be filled, each player is real and used once, each is
 * eligible for the spot they occupy, and the roster fits inside the salary cap.
 *
 * Used by the builder to gate submission and again when scoring, so an entry
 * crafted outside the UI cannot buy an illegal roster: the leaderboard
 * re-validates every submitted lineup against the stored salaries and cap.
 */
export function validateLineup(
  selections: LineupSelection[],
  playersById: Map<string, ContestPlayer>,
  slots: RosterSlot[],
  salaryCap: number,
  captain: CaptainRules = { enabled: false, multiplier: 1 },
): LineupValidation {
  const errors: string[] = [];
  let captainPlayerId: string | null = null;
  let captainCount = 0;
  const slotById = new Map(slots.map((slot) => [slot.id, slot]));
  const seenSlots = new Set<string>();
  const seenPlayers = new Set<string>();
  let salaryUsed = 0;
  let filledSlots = 0;

  for (const selection of selections) {
    const slot = slotById.get(selection.slotId);
    if (!slot) {
      errors.push(`Unknown roster slot "${selection.slotId}"`);
      continue;
    }
    if (seenSlots.has(selection.slotId)) {
      errors.push(`Slot ${slot.label} was filled more than once`);
      continue;
    }
    seenSlots.add(selection.slotId);

    const player = playersById.get(selection.playerId);
    if (!player) {
      errors.push(`Unknown player in ${slot.label}`);
      continue;
    }
    // Each game of a player is its own entry: the same person in two games
    // can both be rostered, but one game of theirs cannot be taken twice.
    if (seenPlayers.has(player.id)) {
      errors.push(`${player.name} appears more than once`);
      continue;
    }
    seenPlayers.add(player.id);

    if (!isEligible(player, slot)) {
      errors.push(`${player.name} (${player.position}) is not eligible for ${slot.label}`);
      continue;
    }
    const isCaptain = Boolean(selection.captain) && captain.enabled;
    if (isCaptain) {
      captainCount += 1;
      captainPlayerId = player.id;
    }
    salaryUsed += effectiveSalary(player.salary, isCaptain, captain.multiplier);
    filledSlots += 1;
  }

  for (const slot of slots) {
    if (!seenSlots.has(slot.id)) errors.push(`${slot.label} is empty`);
  }

  if (captain.enabled) {
    // A captain is optional; the entry screen asks before going on without one.
    if (captainCount > 1) errors.push('Only one player can be captain');
  }

  if (salaryCap > 0 && salaryUsed > salaryCap) {
    errors.push(`Over the salary cap by ${formatMoney(salaryUsed - salaryCap)}`);
  }

  return {
    valid: errors.length === 0,
    errors,
    salaryUsed,
    filledSlots,
    totalSlots: slots.length,
    captainPlayerId,
  };
}

/** Game-winner picks must cover every game once they are enabled. */
/**
 * Only games that can actually be picked are required.
 *
 * A game whose line has not posted cannot be picked — the picker disables it —
 * so demanding a pick for it was a deadlock: the entry could never be
 * submitted and nothing on screen said why. Those games are picked later, when
 * the line arrives and before the contest locks.
 */
export function validatePicks(picks: Record<string, string>, games: ContestGame[]): string[] {
  const errors: string[] = [];
  for (const game of games) {
    if (!hasSpread(game)) continue;
    const pick = picks[game.id];
    if (!pick) {
      errors.push(`Pick a winner for ${game.shortName}`);
      continue;
    }
    if (pick !== game.home.id && pick !== game.away.id) {
      errors.push(`Invalid winner selection for ${game.shortName}`);
    }
  }
  return errors;
}

export function validateEntry(
  contest: Contest,
  selections: LineupSelection[],
  picks: Record<string, string>,
  playersById: Map<string, ContestPlayer>,
): LineupValidation {
  const lineup = validateLineup(selections, playersById, contest.rosterSlots, contest.salaryCapInfo.cap, {
    enabled: captainEnabled(contest),
    multiplier: captainMultiplier(contest),
  });
  const pickErrors = contest.gameWinner.enabled ? validatePicks(picks, contest.games) : [];
  return {
    ...lineup,
    errors: [...lineup.errors, ...pickErrors],
    valid: lineup.valid && pickErrors.length === 0,
  };
}

export function formatMoney(value: number): string {
  const sign = value < 0 ? '-' : '';
  return `${sign}$${Math.abs(Math.round(value)).toLocaleString('en-US')}`;
}

