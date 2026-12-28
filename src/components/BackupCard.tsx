import { useState } from 'react';
import type { Contest, ContestPlayer, LineupSelection } from '../types';
import { formatMoney } from '../lib/engine/lineup';
import { formatGameTime } from '../lib/engine/contestState';
import { backupCandidates, gameIndex, gameOf, type Backup } from '../lib/engine/substitution';

/**
 * A player in your lineup is questionable: pick a backup now, and if he is
 * ruled out before his game, the backup comes in on his own — no need to be
 * watching. Same rules as a swap: no more than he cost, eligible for the spot,
 * and a game that hasn't started.
 */
export function BackupCard({
  contest,
  players,
  playersById,
  lineup,
  doubtful,
  backups,
  onChoose,
}: {
  contest: Contest;
  players: ContestPlayer[];
  playersById: Map<string, ContestPlayer>;
  /** The lineup that counts now, swaps applied. */
  lineup: LineupSelection[];
  /** Lines whose player is in doubt and whose game has not started. */
  doubtful: LineupSelection[];
  backups: Record<string, Backup>;
  onChoose: (slotId: string, forId: string, inId: string | null) => Promise<void>;
}) {
  const [choosing, setChoosing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const games = gameIndex(contest.games);
  const taken = new Set(lineup.map((line) => line.playerId));

  const choose = async (slotId: string, forId: string, inId: string | null) => {
    setBusy(true);
    try {
      await onChoose(slotId, forId, inId);
      setChoosing(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card swapcard">
      {doubtful.map((line) => {
        const player = playersById.get(line.playerId);
        const slot = contest.rosterSlots.find((entry) => entry.id === line.slotId);
        if (!player || !slot) return null;
        const status = contest.questionable?.[player.id]?.status ?? 'Questionable';
        const game = gameOf(player, games);
        const current = backups[line.slotId]?.for === player.id ? playersById.get(backups[line.slotId].in) : undefined;
        const open = choosing === line.slotId;
        const candidates = open
          ? backupCandidates(player, slot, {
              players,
              games: contest.games,
              taken,
              outs: contest.outs,
              questionable: contest.questionable,
              now: Date.now(),
            })
          : [];
        return (
          <div key={line.slotId} className="swapcard__item">
            <div className="row row--between" style={{ gap: 10, alignItems: 'flex-start' }}>
              <span style={{ minWidth: 0 }}>
                <span className="swapcard__q">{status.toUpperCase()}</span> <strong>{player.name}</strong>
                <div className="tiny muted" style={{ marginTop: 2 }}>
                  {current ? (
                    <>
                      Backup: <strong>{current.name}</strong>. If he's ruled out before his game
                      {game ? ` (${formatGameTime(game.startTime)})` : ''}, {current.name.split(' ').slice(-1)[0]} comes
                      in automatically.
                    </>
                  ) : (
                    <>
                      Pick a backup up to <strong>{formatMoney(player.salary)}</strong>. If he's ruled out before his
                      game{game ? ` (${formatGameTime(game.startTime)})` : ''}, your backup comes in automatically.
                    </>
                  )}
                </div>
              </span>
              <button
                type="button"
                className={`btn btn--sm${open || current ? '' : ' btn--primary'}`}
                onClick={() => setChoosing(open ? null : line.slotId)}
              >
                {open ? 'Close' : current ? 'Change' : 'Pick backup'}
              </button>
            </div>

            {open ? (
              <>
                {current ? (
                  <button
                    type="button"
                    className="tiny swapcard__clear"
                    disabled={busy}
                    onClick={() => void choose(line.slotId, player.id, null)}
                  >
                    No backup
                  </button>
                ) : null}
                {candidates.length === 0 ? (
                  <p className="tiny faint" style={{ margin: '10px 0 0' }}>
                    Nobody eligible fits that salary with a game at or after his.
                  </p>
                ) : (
                  <div className="swapcard__list">
                    {candidates.slice(0, 40).map((option) => {
                      const theirs = gameOf(option, games);
                      return (
                        <button
                          key={option.id}
                          type="button"
                          className={`swapcard__pick${current?.id === option.id ? ' swapcard__pick--on' : ''}`}
                          disabled={busy}
                          onClick={() => void choose(line.slotId, player.id, option.id)}
                        >
                          <span className="swapcard__who">
                            <strong>{option.name}</strong>
                            <span className="tiny faint">
                              {option.position} · {option.teamAbbr} {option.isHome ? 'vs' : '@'} {option.opponentAbbr}
                              {theirs ? ` · ${formatGameTime(theirs.startTime)}` : ''}
                            </span>
                          </span>
                          <span className="swapcard__nums">
                            <span className="num">{formatMoney(option.salary)}</span>
                            <span className="tiny faint">proj {(option.projection?.normalized ?? 0).toFixed(1)}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
