import { STATS_BY_SPORT, statMeta } from '../lib/stats';
import type { Contest, Sport } from '../types';

const SPORT_LABELS: Record<string, string> = { nfl: 'NFL', ncaaf: 'College football', mlb: 'MLB', nba: 'NBA' };

/** "+6", "−2", "+1 per 25": how a stat scores, said the way people say it. */
export function formatRule(value: number): string {
  if (value === 0) return '0';
  const sign = value > 0 ? '+' : '−';
  const abs = Math.abs(value);
  // Fractions of a point per yard read better as "a point every N".
  if (abs < 1) {
    const every = 1 / abs;
    if (Math.abs(every - Math.round(every)) < 1e-6) return `${sign}1 per ${Math.round(every)}`;
  }
  return `${sign}${Number(abs.toFixed(2))}`;
}

/**
 * A contest's scoring, in the stat catalog's order (passing, rushing,
 * receiving, kicking, defense…) rather than whatever order it was saved in,
 * with stats worth nothing left out.
 */
export function ScoringRules({ contest }: { contest: Contest }) {
  // Football and college football share one table; show each sport once.
  const sports = contest.sports.filter((sport, index) => contest.sports.indexOf(sport) === index);
  return (
    <div className="stack" style={{ gap: 14 }}>
      {sports.map((sport) => {
        const table = contest.scoring[sport as Sport];
        if (!table) return null;
        const order = new Map(STATS_BY_SPORT[sport as Sport].map((stat, index) => [stat.key, index]));
        const rank = (key: string) => order.get(key) ?? 999;
        const values = Object.entries(table.values)
          .filter(([, value]) => value !== 0)
          .sort(([a], [b]) => rank(a) - rank(b));
        const tiers = Object.entries(table.tiers ?? {}).sort(([a], [b]) => rank(a) - rank(b));
        return (
          <div key={sport}>
            {sports.length > 1 ? (
              <div className="eyebrow" style={{ marginBottom: 6 }}>
                {SPORT_LABELS[sport] ?? sport.toUpperCase()}
              </div>
            ) : null}
            <div className="rules">
              {values.map(([key, value]) => (
                <div className="rules__row" key={key}>
                  <span className="rules__label">{statMeta(sport as Sport, key).label}</span>
                  <span className={`rules__pts num${value < 0 ? ' rules__pts--neg' : ''}`}>{formatRule(value)}</span>
                </div>
              ))}
            </div>
            {tiers.map(([key, list]) => (
              <div key={key} className="rules__tiers">
                <div className="rules__label" style={{ marginBottom: 6 }}>
                  {statMeta(sport as Sport, key).label}
                </div>
                <div className="rules__tierlist">
                  {list.map((tier) => (
                    <span className="rules__tier" key={`${tier.min}-${tier.max}`}>
                      <span className="faint">
                        {tier.max === null ? `${tier.min}+` : tier.min === tier.max ? tier.min : `${tier.min}–${tier.max}`}
                      </span>
                      <span className={`num${tier.points < 0 ? ' rules__pts--neg' : ''}`}>{formatRule(tier.points)}</span>
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
