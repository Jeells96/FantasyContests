import { useMemo, useState } from 'react';
import type { Contest, ContestPlayer, FeedPlay } from '../types';
import { PlayerName } from './PlayerName';

/**
 * The live log.
 *
 * One row per play, not per player. The old feed watched box-score totals and
 * invented a play to explain each change, which is how it once credited a score
 * to a team that did not have the ball. Everything here was stated by the feed:
 * the words, the clock, the situation and the score at that moment.
 */
export function PlayFeed({
  contest,
  players,
  owners,
  locked,
  onOpenPlayer,
}: {
  contest: Contest;
  players: ContestPlayer[];
  owners: Map<string, { label: string; isSelf: boolean; isCaptain: boolean }[]>;
  locked: boolean;
  onOpenPlayer?: (playerId: string) => void;
}) {
  const [filter, setFilter] = useState<'all' | 'mine' | 'rostered'>('all');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);

  const feed = contest.playFeed ?? [];
  const totals = useMemo(
    () => new Map(players.map((player) => [player.id, player.normalizedPoints ?? 0])),
    [players],
  );
  const positions = useMemo(
    () => new Map(players.map((player) => [player.id, player.position])),
    [players],
  );

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return feed.filter((play) => {
      if (needle && !play.players.some((person) => person.playerName.toLowerCase().includes(needle))) {
        return false;
      }
      if (filter === 'all') return true;
      return play.players.some((person) => {
        const held = owners.get(person.playerId);
        if (!held || held.length === 0) return false;
        return filter === 'rostered' ? true : held.some((owner) => owner.isSelf);
      });
    });
  }, [feed, filter, query, owners]);

  const rows = expanded ? shown : shown.slice(0, PREVIEW);

  if (feed.length === 0) {
    return (
      <div className="card card--tight">
        <div className="eyebrow" style={{ marginBottom: 8 }}>
          Live log
        </div>
        <p className="tiny faint" style={{ margin: 0 }}>
          Nothing yet. Every play involving someone in this pool shows up here as it happens, newest first.
        </p>
      </div>
    );
  }

  return (
    <div className="card card--tight">
      <div className="row row--between" style={{ marginBottom: 8, gap: 8 }}>
        <div className="eyebrow">Live log</div>
        <span className="tiny faint num">{feed.length} plays</span>
      </div>

      <div className="feed-filters">
        {(
          [
            ['all', 'All'],
            ['rostered', 'Rostered'],
            ['mine', 'Mine'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={`feed-filter${filter === value ? ' feed-filter--on' : ''}`}
            onClick={() => setFilter(value)}
            // Nobody's roster is public before the lock, so there is nothing to
            // filter by yet and the control says so rather than doing nothing.
            disabled={!locked && value !== 'all'}
            title={!locked && value !== 'all' ? 'Rosters are hidden until the contest locks' : undefined}
          >
            {label}
          </button>
        ))}
        <input
          className="feed-search"
          type="search"
          autoComplete="off"
          placeholder="Player…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Show only one player's plays"
        />
      </div>

      {rows.length === 0 ? (
        <p className="tiny faint" style={{ margin: '10px 0 0' }}>
          No plays match that yet.
        </p>
      ) : (
        <div className="playlist">
          {rows.map((play) => (
            <PlayRow
              key={play.id}
              play={play}
              owners={owners}
              locked={locked}
              totals={totals}
              positions={positions}
              onOpenPlayer={onOpenPlayer}
            />
          ))}
        </div>
      )}

      {shown.length > PREVIEW ? (
        <button
          type="button"
          className="btn btn--sm btn--ghost btn--block"
          style={{ marginTop: 8 }}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? 'Show less' : `Show all ${shown.length}`}
        </button>
      ) : null}
    </div>
  );
}

const PREVIEW = 8;

function PlayRow({
  play,
  owners,
  locked,
  totals,
  positions,
  onOpenPlayer,
}: {
  play: FeedPlay;
  owners: Map<string, { label: string; isSelf: boolean; isCaptain: boolean }[]>;
  locked: boolean;
  totals: Map<string, number>;
  positions: Map<string, string>;
  onOpenPlayer?: (playerId: string) => void;
}) {
  const mine = play.players.some((person) => owners.get(person.playerId)?.some((owner) => owner.isSelf));
  return (
    <div className={`play${mine ? ' play--mine' : ''}${play.scoring ? ' play--scoring' : ''}`}>
      {/* When and where, in the space the row already had. */}
      <div className="play__when">
        {play.period ? <b>{play.period}</b> : null}
        {play.clock ? <span className="num">{play.clock}</span> : null}
        {play.situation ? <i>{play.situation}</i> : null}
        {play.spot ? <i className={`play__spot${play.redZone ? ' play__spot--rz' : ''}`}>{play.spot}</i> : null}
      </div>

      <div className="play__main">
        <div className="play__text">
          {play.description}
          {play.scoreLine ? <span className="play__where num">{play.scoreLine}</span> : null}
        </div>

        {play.players.map((person) => {
          const held = owners.get(person.playerId);
          const total = totals.get(person.playerId);
          const position = positions.get(person.playerId);
          return (
            <div className="play__pl" key={`${play.id}-${person.playerId}`}>
              <div className="play__pl-top">
                <PointsTag value={person.points} />
                <span className="play__plname">
                  <PlayerName name={person.playerName} playerId={person.playerId} onOpenPlayer={onOpenPlayer} />
                </span>
                {locked && held && held.length > 0 ? (
                  <span className="play__owners">
                    {held.map((owner, index) => (
                      <span
                        key={`${owner.label}-${index}`}
                        className={`owner-tag${owner.isSelf ? ' owner-tag--self' : ''}`}
                      >
                        {owner.isCaptain ? <span className="owner-tag__cpt">C</span> : null}
                        {owner.label}
                      </span>
                    ))}
                  </span>
                ) : null}
              </div>
              <div className="play__pl-sub tiny faint">
                {[position, person.teamAbbr].filter(Boolean).join(' · ')}
                {person.statLine ? ` · ${person.statLine}` : ''}
                {total != null ? (
                  <>
                    {' · '}
                    <b className="num play__today">{total.toFixed(1)}</b> today
                  </>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * What the play was worth.
 *
 * A dash is not a zero: it means the feed attached no stats to this play, which
 * usually means the call was reversed. The player's running total beside it is
 * still authoritative, so saying "0.00" there would be a lie.
 */
function PointsTag({ value }: { value: number | null }) {
  if (value == null) {
    return (
      <span
        className="play__pts play__pts--none num"
        title="The feed attached no stats to this play — usually a reversed call. The running total is still right."
      >
        —
      </span>
    );
  }
  return (
    <span className={`play__pts num${value < 0 ? ' play__pts--neg' : value === 0 ? ' play__pts--none' : ''}`}>
      {value > 0 ? '+' : ''}
      {value.toFixed(2)}
    </span>
  );
}
