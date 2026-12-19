import type { Sport, StatMap } from '../../types';

/**
 * Sleeper's per-play stat keys, translated into this app's scoring keys.
 *
 * Every entry below was taken from real play data rather than from memory: a
 * week of CFB (85 distinct keys), a week of NBA (21) and a week of MLB (8) were
 * dumped and counted, so the mappings cover what the feed actually sends.
 */

/** Football, which Sleeper keys identically for the NFL and college. */
const FOOTBALL: Record<string, string> = {
  pass_yd: 'passYds',
  pass_td: 'passTD',
  pass_int: 'passInt',
  rush_yd: 'rushYds',
  rush_td: 'rushTD',
  rec: 'rec',
  rec_yd: 'recYds',
  rec_td: 'recTD',
  fum_lost: 'fumLost',
  xpm: 'xpMade',
  xpmiss: 'xpMissed',
  kr_td: 'krTD',
  pr_td: 'prTD',
  // Sleeper reports two-point conversions as completions of a conversion try.
  conv_cmp: 'twoPt',
};

/**
 * Field goals pay by distance here, so `fgm` alone is deliberately not mapped —
 * the scoring table leaves it at zero precisely so a kicker is never counted
 * twice. Sleeper's buckets are narrower than ours, so they fold inward.
 */
const FOOTBALL_FG: Record<string, string> = {
  fgm_20_29: 'fgMade0_39',
  fgm_30_39: 'fgMade0_39',
  fgm_40_49: 'fgMade40_49',
  fgm_50_59: 'fgMade50_59',
  fgmiss: 'fgMissed',
  fgmiss_30_39: 'fgMissed',
  fgmiss_40_49: 'fgMissed',
  fgmiss_50_59: 'fgMissed',
  fgmiss_50p: 'fgMissed',
};

const BASKETBALL: Record<string, string> = {
  pts: 'pts',
  tpm: 'fg3m',
  reb: 'reb',
  ast: 'ast',
  stl: 'stl',
  blk: 'blk',
  to: 'tov',
};

/**
 * Baseball. Sleeper's play stats are a player's running game line rather than
 * what one play produced (verified: a pitcher's `p_outs` climbs 9, 10, 11, 12
 * across consecutive plays), so these are applied to a *difference* between
 * two plays, not to the raw numbers. See `deltaStats` in feed.ts.
 *
 * `hits` is all Sleeper gives — it does not say whether a hit was a single or a
 * double — so a hit is paid at the single rate and the description carries the
 * detail. Extra-base hits are therefore under-credited in the per-play figure;
 * the authoritative total still comes from the box score, which does split them.
 */
const BASEBALL: Record<string, string> = {
  hits: 'singles',
  rbis: 'rbi',
  b_strike_outs: 'so',
  p_strike_outs: 'pitchSO',
  p_outs: 'pitchOuts',
  earned_runs: 'pitchER',
};

const TABLES: Record<Sport, Record<string, string>> = {
  nfl: { ...FOOTBALL, ...FOOTBALL_FG },
  ncaaf: { ...FOOTBALL, ...FOOTBALL_FG },
  nba: BASKETBALL,
  mlb: BASEBALL,
};

/** True when Sleeper sends running game totals rather than per-play changes. */
export function statsAreCumulative(sport: Sport): boolean {
  return sport === 'mlb';
}

/**
 * Translate one Sleeper stat line into this app's keys, dropping everything the
 * scoring table has no opinion about (targets, air yards, distance buckets).
 */
export function translateStats(sport: Sport, stats: Record<string, number> | null | undefined): StatMap {
  if (!stats) return {};
  const table = TABLES[sport];
  const out: StatMap = {};
  for (const [key, value] of Object.entries(stats)) {
    const mapped = table[key];
    if (!mapped || !Number.isFinite(value) || value === 0) continue;
    out[mapped] = (out[mapped] ?? 0) + value;
  }
  return out;
}

/** The difference between two running totals, keeping only what moved. */
export function deltaStats(before: Record<string, number> | null | undefined, after: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(after)) {
    const previous = before?.[key] ?? 0;
    const change = round3(value - previous);
    if (change !== 0) out[key] = change;
  }
  return out;
}

/**
 * Innings pitched are written as 5.1 and 5.2 to mean "and one out" and "and two
 * outs", so plain subtraction produces nonsense. Outs are what the scoring
 * table actually pays, and `p_outs` is a clean integer, so innings are dropped
 * from the delta rather than mangled.
 */
function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Human-readable summary of what a player did, e.g. "9 rush yd, 1 TD". */
const LABELS: [string, string][] = [
  ['passYds', 'pass yd'],
  ['passTD', 'pass TD'],
  ['passInt', 'INT'],
  ['rushYds', 'rush yd'],
  ['rushTD', 'rush TD'],
  ['rec', 'rec'],
  ['recYds', 'rec yd'],
  ['recTD', 'TD'],
  ['fgMade0_39', 'FG'],
  ['fgMade40_49', 'FG'],
  ['fgMade50_59', 'FG'],
  ['fgMissed', 'FG miss'],
  ['xpMade', 'XP'],
  ['fumLost', 'FUM lost'],
  ['twoPt', '2PT'],
  ['pts', 'pts'],
  ['fg3m', '3PM'],
  ['reb', 'reb'],
  ['ast', 'ast'],
  ['stl', 'stl'],
  ['blk', 'blk'],
  ['tov', 'TO'],
  ['singles', 'hit'],
  ['rbi', 'RBI'],
  ['so', 'K'],
  ['pitchSO', 'K'],
  ['pitchOuts', 'out'],
  ['pitchER', 'ER'],
];

export function statLineFrom(stats: StatMap): string {
  const out: string[] = [];
  for (const [key, label] of LABELS) {
    const value = stats[key];
    if (!value) continue;
    out.push(`${value > 0 ? '' : '-'}${Math.abs(round3(value))} ${label}`);
  }
  return out.join(', ');
}
