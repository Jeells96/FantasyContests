import { useState } from 'react';
import type { Contest, ContestPlayer, LineupSelection } from '../types';
import { formatMoney } from '../lib/engine/lineup';
import { formatGameTime } from '../lib/engine/contestState';
import { gameIndex, gameOf, swapCandidates } from '../lib/engine/substitution';

/**
 * A player in your lineup has been ruled out: pick who replaces him.
 *
 * Anyone whose game has not started can come in, for no more than was paid for
 * the player going out — there is no extra money. Shown at the top of the
 * contest page so it is the first thing seen after the notification.
 */
export function SwapCard({
  contest,
  players,
  playersById,
  lineup,
  open,
  onSwap,
}: {
  contest: Contest;
  players: ContestPlayer[];
  playersById: Map<string, ContestPlayer>;
  /** The lineup that counts now, swaps applied. */
  lineup: LineupSelection[];
  /** Lines whose player is ruled out and can still be swapped. */
  open: LineupSelection[];
  onSwap: (slotId: string, outId: string, inId: string) => Promise<void>;
}) {
  const [choosing, setChoosing] = useState<string | null>(open.length === 1 ? open[0].slotId : null);
  const [busy, setBusy] = useState(false);
  const games = gameIndex(contest.games);
  const taken = new Set(lineup.map((line) => line.playerId));

  return (
    <div className="card swapcard">
      {open.map((line) => {
        const going = playersById.get(line.playerId);
        const slot = contest.rosterSlots.find((entry) => entry.id === line.slotId);
        if (!going || !slot) return null;
        const game = gameOf(going, games);
        const candidates = choosing === line.slotId
          ? swapCandidates(going, slot, { players, games: contest.games, taken, outs: contest.outs, now: Date.now() })
          : [];
        return (
          <div key={line.slotId} className="swapcard__item">
            <div className="row row--between" style={{ gap: 10, alignItems: 'flex-start' }}>
              <span style={{ minWidth: 0 }}>
                <span className="swapcard__out">OUT</span>{' '}
                <strong>{going.name}</strong>
                <div className="tiny muted" style={{ marginTop: 2 }}>
                  Swap in anyone up to <strong>{formatMoney(going.salary)}</strong> whose game hasn't started
                  {game ? ` · his game ${formatGameTime(game.startTime)}` : ''}.
                </div>
              </span>
              <button
                type="button"
                className={`btn btn--sm${choosing === line.slotId ? '' : ' btn--primary'}`}
                onClick={() => setChoosing(choosing === line.slotId ? null : line.slotId)}
              >
                {choosing === line.slotId ? 'Close' : 'Swap'}
              </button>
            </div>

            {choosing === line.slotId ? (
              candidates.length === 0 ? (
                <p className="tiny faint" style={{ margin: '10px 0 0' }}>
                  Nobody eligible fits that salary right now.
                </p>
              ) : (
                <div className="swapcard__list">
                  {candidates.slice(0, 40).map((player) => {
                    const theirs = gameOf(player, games);
                    return (
                      <button
                        key={player.id}
                        type="button"
                        className="swapcard__pick"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await onSwap(line.slotId, going.id, player.id);
                            setChoosing(null);
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        <span className="swapcard__who">
                          <strong>{player.name}</strong>
                          <span className="tiny faint">
                            {player.position} · {player.teamAbbr} {player.isHome ? 'vs' : '@'} {player.opponentAbbr}
                            {theirs ? ` · ${formatGameTime(theirs.startTime)}` : ''}
                          </span>
                        </span>
                        <span className="swapcard__nums">
                          <span className="num">{formatMoney(player.salary)}</span>
                          <span className="tiny faint">proj {(player.projection?.normalized ?? 0).toFixed(1)}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
