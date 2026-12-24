import type { Contest } from '../types';

/** How many of the contest's games have started. */
export function gamesUnderway(contest: Pick<Contest, 'games'>, now: Date = new Date()): number {
  return contest.games.filter((game) => {
    const start = Date.parse(game.startTime);
    return game.state !== 'pre' || (Number.isFinite(start) && now.getTime() >= start);
  }).length;
}

/** Remembered on this phone so the question is asked once per contest. */
const KEY = 'fantasycontests.lateOk.v1';

export function lateEntryAcknowledged(contestId: string): boolean {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]).includes(contestId);
  } catch {
    return false;
  }
}

export function acknowledgeLateEntry(contestId: string): void {
  try {
    const seen = JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[];
    if (!seen.includes(contestId)) localStorage.setItem(KEY, JSON.stringify([...seen, contestId].slice(-50)));
  } catch {
    // Not remembered: they are just asked again next time.
  }
}

/**
 * Joining after the start: everyone who entered on time could pick from every
 * game, and a late entry can't. Says so plainly and asks before going on.
 */
export function LateEntryWarning({
  contest,
  onContinue,
  onBack,
  backLabel = 'No thanks',
  busy = false,
}: {
  contest: Pick<Contest, 'games'>;
  onContinue: () => void;
  onBack: () => void;
  backLabel?: string;
  busy?: boolean;
}) {
  const total = contest.games.length;
  const started = gamesUnderway(contest);
  const left = total - started;
  return (
    <div className="card stack late-warning">
      <div className="late-warning__title">You'd be entering late</div>
      <p className="late-warning__text">
        {started} of {total} {total === 1 ? 'game has' : 'games have'} already started. Everyone who entered on time
        picked players and winners from all {total}. You can only pick from the {left} that{' '}
        {left === 1 ? "hasn't" : "haven't"} started, so you'll be at a disadvantage.
      </p>
      <p className="late-warning__text">Do you still want to enter?</p>
      <div className="invite__actions">
        <button type="button" className="btn btn--lg" disabled={busy} onClick={onBack}>
          {backLabel}
        </button>
        <button type="button" className="btn btn--lg btn--primary" disabled={busy} onClick={onContinue}>
          Enter anyway
        </button>
      </div>
    </div>
  );
}
