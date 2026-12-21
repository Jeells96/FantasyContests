import { useState } from 'react';

export interface Owner {
  label: string;
  isSelf: boolean;
  isCaptain: boolean;
  /** Leaderboard position; lower is better. */
  rank: number;
}

/** How many badges show before the rest fold into "+N". */
const SHOWN = 3;

/**
 * Who has this player, kept to one short row.
 *
 * You first, then the others in leaderboard order, three at most. The rest
 * fold into a "+N" badge that opens the full list, so a big contest never
 * spills off the screen or over the player's name.
 */
export function OwnerBadges({ owners }: { owners?: Owner[] }) {
  const [open, setOpen] = useState(false);
  if (!owners || owners.length === 0) return null;
  const ordered = [...owners].sort((a, b) => Number(b.isSelf) - Number(a.isSelf) || a.rank - b.rank);
  const shown = open ? ordered : ordered.slice(0, SHOWN);
  const hidden = ordered.length - shown.length;
  return (
    <span className={`owners${open ? ' owners--open' : ''}`}>
      {shown.map((owner, index) => (
        <span key={`${owner.label}-${index}`} className={`owner-tag${owner.isSelf ? ' owner-tag--self' : ''}`}>
          {owner.isCaptain ? <span className="owner-tag__cpt">C</span> : null}
          {owner.label}
        </span>
      ))}
      {hidden > 0 || open ? (
        <button
          type="button"
          className="owner-tag owner-tag--more"
          onClick={(event) => {
            event.stopPropagation();
            setOpen((value) => !value);
          }}
          aria-expanded={open}
          aria-label={open ? 'Show fewer' : `${hidden} more teams have this player`}
        >
          {open ? 'less' : `+${hidden}`}
        </button>
      ) : null}
    </span>
  );
}
