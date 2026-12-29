import { Link } from 'react-router-dom';
import type { Contest } from '../types';
import { deriveStatus, formatCountdown, formatDateTime, lateEntryOpen } from '../lib/engine/contestState';

/**
 * One contest in the list: its name, one line of detail, and when it locks.
 *
 * Sharing and managing live inside the contest (its Info tab), so a row here
 * is just a way in.
 */
export function ContestCard({
  contest,
  entered,
  openPicks = 0,
}: {
  contest: Contest;
  entered: boolean;
  isOwner?: boolean;
  /** Spread picks whose line has posted but which this device has not made. */
  openPicks?: number;
}) {
  const status = deriveStatus(contest);
  const untilLock = Date.parse(contest.lockTime) - Date.now();
  // Started, but there is still time to get in.
  const lateOpen = !entered && status === 'live' && lateEntryOpen(contest);
  const sports = contest.sports.map((sport) => SPORT_LABEL[sport] ?? sport.toUpperCase()).join(' + ');

  return (
    <Link to={`/contest/${contest.id}`} className="crow" style={{ color: 'inherit' }}>
      <span className="crow__main">
        <span className="crow__name">{contest.name}</span>
        <span className="crow__meta">
          {sports} · {contest.games.length} {contest.games.length === 1 ? 'game' : 'games'} ·{' '}
          {contest.entrantCount} {contest.entrantCount === 1 ? 'entry' : 'entries'}
        </span>
        {entered || openPicks > 0 || lateOpen ? (
          <span className="crow__flags">
            {entered ? <span className="crow__flag crow__flag--in">Entered</span> : null}
            {lateOpen ? <span className="crow__flag crow__flag--todo">Late entry open</span> : null}
            {openPicks > 0 ? (
              <span className="crow__flag crow__flag--todo">
                {openPicks} pick{openPicks === 1 ? '' : 's'} to make
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
      <span className="crow__side">
        {status === 'live' ? (
          <>
            <span className="crow__live">
              <span className="dot dot--pulse" /> Live
            </span>
            {/* How far through the slate, from the games the contest already carries. */}
            {contest.games.length > 1 ? (
              <span className="crow__sub num">
                {contest.games.filter((game) => game.state === 'post').length}/{contest.games.length} final
              </span>
            ) : null}
          </>
        ) : status === 'open' ? (
          <>
            <span className="crow__when num">{formatCountdown(untilLock)}</span>
            <span className="crow__sub">{formatDateTime(contest.lockTime)}</span>
          </>
        ) : (
          <span className="crow__sub">Final</span>
        )}
      </span>
    </Link>
  );
}

const SPORT_LABEL: Record<string, string> = { nfl: 'NFL', ncaaf: 'CFB', mlb: 'MLB', nba: 'NBA' };

/**
 * A finished contest, in one line.
 *
 * A contest that is over is a result, not an invitation to do anything, so it
 * gets a line rather than a card: who won, and by how much. They pile up week
 * on week, and a season of them should not be what stands between someone and
 * the contest they are actually playing.
 */
export function CompletedContestRow({ contest, uid }: { contest: Contest; uid: string }) {
  const winner = (contest.results ?? []).find((row) => row.rank === 1);
  const mine = (contest.results ?? []).find((row) => row.uid === uid);
  const iWon = Boolean(winner && mine && winner.uid === mine.uid);

  return (
    <Link to={`/contest/${contest.id}`} className="done-row" style={{ color: 'inherit' }}>
      <span className="done-row__main">
        <span className="done-row__name">{contest.name}</span>
        <span className="tiny faint">
          {formatDateTime(contest.lockTime)}
          {mine && !iWon ? ` · you finished ${ordinal(mine.rank)}` : ''}
        </span>
      </span>
      <span className="done-row__result">
        {winner ? (
          <>
            <span className={`done-row__winner${iWon ? ' done-row__winner--me' : ''}`}>
              {iWon ? 'You won' : winner.displayName}
            </span>
            <span className="tiny faint num">{winner.total.toFixed(1)}</span>
          </>
        ) : (
          <span className="tiny faint">Final</span>
        )}
      </span>
    </Link>
  );
}

function ordinal(rank: number): string {
  const tens = rank % 100;
  if (tens >= 11 && tens <= 13) return `${rank}th`;
  return `${rank}${['th', 'st', 'nd', 'rd'][rank % 10] ?? 'th'}`;
}
