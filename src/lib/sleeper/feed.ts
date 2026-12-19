import type { ContestGame, ContestPlayer, FeedPlay, FeedPlayPlayer, Sport, StatMap } from '../../types';
import { computeRawFantasyPoints } from '../scoring';
import type { ContestScoring } from '../../types';
import { normalizationFactor } from '../engine/normalization';
import type { NormalizationInfo } from '../../types';
import type { SleeperPlay } from './client';
import { deltaStats, statLineFrom, statsAreCumulative, translateStats } from './statKeys';

/**
 * Turning Sleeper's raw plays into feed rows.
 *
 * The shape differs per sport and no amount of wishing makes it uniform:
 * football carries a `fantasy_description` plus down and distance, basketball
 * has a plain description and a game clock, and baseball is pitch-level with
 * innings and running totals. Each gets its own reader below, and they all
 * produce the same `FeedPlay`.
 */

/** Sleeper and ESPN disagree on a handful of abbreviations. */
const TEAM_ALIASES: Record<string, string> = {
  WSH: 'WAS',
  WAS: 'WSH',
  JAC: 'JAX',
  JAX: 'JAC',
  LAR: 'LA',
  LA: 'LAR',
  SD: 'SDG',
  SDG: 'SD',
  TB: 'TBB',
  TBB: 'TB',
  KC: 'KCC',
  KCC: 'KC',
  NO: 'NOS',
  NOS: 'NO',
  SF: 'SFO',
  SFO: 'SF',
  CHW: 'CWS',
  CWS: 'CHW',
  ARI: 'ARZ',
  ARZ: 'ARI',
};

function teamMatches(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const x = a.toUpperCase();
  const y = b.toUpperCase();
  return x === y || TEAM_ALIASES[x] === y || TEAM_ALIASES[y] === x;
}

/** Names are matched loosely: punctuation and suffixes vary between feeds. */
export function nameKey(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\b(jr|sr|ii|iii|iv|v)\b/g, '')
    .replace(/[^a-z ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Everything a reader needs to attribute a play to this contest. */
export interface FeedContext {
  sport: Sport;
  players: ContestPlayer[];
  games: ContestGame[];
  scoring: ContestScoring;
  normalization?: NormalizationInfo;
  /** Sleeper player id -> this contest's player id. */
  bySleeperId: Map<string, string>;
}

interface Resolver {
  byId: (sleeperId: string) => ContestPlayer | undefined;
  byName: (name: string, team?: string) => ContestPlayer | undefined;
  gameFor: (team?: string, opponent?: string) => ContestGame | undefined;
  points: (stats: StatMap) => number;
}

function buildResolver(context: FeedContext): Resolver {
  const ours = new Map(context.players.map((player) => [player.id, player]));
  const byName = new Map<string, ContestPlayer>();
  for (const player of context.players) {
    const key = nameKey(player.name);
    // First writer wins, so a duplicate name does not silently reassign plays.
    if (!byName.has(key)) byName.set(key, player);
  }
  const factor = context.normalization ? normalizationFactor(context.normalization, context.sport) : 1;
  return {
    byId: (sleeperId) => {
      const ourId = context.bySleeperId.get(sleeperId);
      return ourId ? ours.get(ourId) : undefined;
    },
    byName: (name, team) => {
      const found = byName.get(nameKey(name));
      if (!found) return undefined;
      // A name match is only trusted when the team agrees, where one is given.
      if (team && !teamMatches(found.teamAbbr, team)) return undefined;
      return found;
    },
    gameFor: (team, opponent) =>
      context.games.find(
        (game) =>
          game.sport === context.sport &&
          ((teamMatches(game.home.abbreviation, team) && (!opponent || teamMatches(game.away.abbreviation, opponent))) ||
            (teamMatches(game.away.abbreviation, team) && (!opponent || teamMatches(game.home.abbreviation, opponent)))),
      ),
    points: (stats) => {
      const raw = computeRawFantasyPoints(stats, context.scoring[context.sport]);
      return Math.round(raw * factor * 100) / 100;
    },
  };
}

const str = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
const num = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return undefined;
};

function clockOf(metadata: Record<string, unknown>): string | undefined {
  const minutes = num(metadata.time_remaining_minutes);
  if (minutes == null) return undefined;
  const seconds = num(metadata.time_remaining_seconds) ?? 0;
  return `${minutes}:${String(Math.trunc(seconds)).padStart(2, '0')}`;
}

/**
 * The names a football description mentions: the player who had the ball, and
 * the receiver after "to". Used only when the feed attached no stats, which
 * happens on reversed calls — the play is still news, so it is kept.
 */
function footballNames(description: string): string[] {
  const text = description.replace(/^TOUCHDOWN!\s*/i, '');
  const out: string[] = [];
  const lead = text.match(/^([A-Za-z.'\-À-ɏ ]+?)\s+-?\d+\s*Yd\b/);
  if (lead) out.push(lead[1].trim());
  const target = text.match(/\bto\s+([A-Za-z.'\-À-ɏ ]+?)\s*$/);
  if (target) out.push(target[1].trim());
  return out;
}

/** Names in a basketball description: everyone capitalised before a verb. */
function basketballNames(description: string): string[] {
  const out: string[] = [];
  const lead = description.match(/^([A-Z][A-Za-z.'\-À-ɏ]*(?: [A-Z][A-Za-z.'\-À-ɏ]*)+)/);
  if (lead) out.push(lead[1].trim());
  // "(Keegan Murray assists)" and "(Domantas Sabonis draws the foul)"
  for (const match of description.matchAll(/\(([A-Z][A-Za-z.'\-À-ɏ]*(?: [A-Z][A-Za-z.'\-À-ɏ]*)+)\s+[a-z]/g)) {
    out.push(match[1].trim());
  }
  return out;
}

function player(
  found: ContestPlayer,
  stats: StatMap,
  resolver: Resolver,
  known: boolean,
): FeedPlayPlayer {
  const line = statLineFrom(stats);
  return {
    playerId: found.id,
    playerName: found.name,
    teamAbbr: found.teamAbbr,
    ...(found.headshot ? { headshot: found.headshot } : {}),
    points: known ? resolver.points(stats) : null,
    ...(line ? { statLine: line } : {}),
  };
}

/**
 * Football, for the NFL and college alike.
 *
 * Sleeper's `play_stats` occasionally carries the wrong yardage, and sometimes
 * omits it entirely — a 31-yard catch has arrived as a reception with no
 * receiving yards at all, which scores it as 1 point instead of 4.1. So the
 * distance is read out of the description, which has been right every time it
 * was checked, and set on whichever line belongs to the player who gained it.
 */
function readFootball(plays: SleeperPlay[], context: FeedContext, resolver: Resolver): FeedPlay[] {
  const out: FeedPlay[] = [];
  for (const play of plays) {
    const metadata = play.metadata ?? {};
    const description = str(metadata.fantasy_description);
    if (!description) continue; // timeouts, kneels, administrative rows

    const team = str(metadata.team);
    const opponent = str(metadata.opponent);
    const kind = str(metadata.play_type) ?? '';
    const yardsFromText = description.match(/(-?\d+)\s*Yd\b/i);
    const authoritativeYards = yardsFromText ? Number(yardsFromText[1]) : num(metadata.yards_gained);
    const isRush = kind.startsWith('rush');
    // Only a completed pass moves yardage; an incompletion or a pick must not.
    const isCatch = kind.startsWith('pass_complete');

    const fixYards = (stats: Record<string, number>): Record<string, number> => {
      if (authoritativeYards == null) return stats;
      const fixed = { ...stats };
      const rusher = fixed.rush_att != null || fixed.rush_yd != null;
      const receiver = fixed.rec != null || fixed.rec_yd != null;
      const passer = fixed.pass_cmp != null || fixed.pass_att != null || fixed.pass_yd != null;
      if (isRush && rusher) fixed.rush_yd = authoritativeYards;
      if (isCatch) {
        if (receiver) fixed.rec_yd = authoritativeYards;
        if (passer) fixed.pass_yd = authoritativeYards;
      }
      return fixed;
    };

    const people: FeedPlayPlayer[] = [];
    for (const row of play.play_stats ?? []) {
      const found = resolver.byId(String(row.player_id));
      if (!found) continue;
      const stats = translateStats(context.sport, fixYards(row.stats ?? {}));
      if (Object.keys(stats).length === 0) continue;
      people.push(player(found, stats, resolver, true));
    }
    if (people.length === 0) {
      for (const name of footballNames(description)) {
        const found = resolver.byName(name, team);
        if (found && !people.some((entry) => entry.playerId === found.id)) {
          people.push(player(found, {}, resolver, false));
        }
      }
    }
    if (people.length === 0) continue; // nobody in this contest was involved

    const game = resolver.gameFor(team, opponent);
    const homePoints = num(metadata.home_points);
    const awayPoints = num(metadata.away_points);
    const teamIsHome = game ? teamMatches(game.home.abbreviation, team) : false;
    const yardLine = num(metadata.yard_line);
    const territory = str(metadata.yard_line_territory);
    const ownHalf = Boolean(territory && team && teamMatches(territory, team));
    const down = num(metadata.down);
    const distance = num(metadata.distance);

    out.push({
      id: `${play.game_id ?? ''}-${play.play_id}`,
      sport: context.sport,
      gameId: game?.id ?? String(play.game_id ?? ''),
      at: new Date(
        str(metadata.play_time) ? Date.parse(str(metadata.play_time) as string) : (play.time ?? Date.now()),
      ).toISOString(),
      description,
      ...(str(metadata.quarter_name) ? { period: `Q${str(metadata.quarter_name)}` } : {}),
      ...(clockOf(metadata) ? { clock: clockOf(metadata) } : {}),
      ...(down && distance != null
        ? { situation: `${['', '1st', '2nd', '3rd', '4th'][down] ?? down} & ${distance === 0 ? 'goal' : distance}` }
        : {}),
      ...(yardLine != null ? { spot: `${ownHalf ? 'OWN' : 'OPP'} ${yardLine}`, redZone: !ownHalf && yardLine <= 20 } : {}),
      ...(homePoints != null && awayPoints != null && game
        ? {
            scoreLine: teamIsHome
              ? `${team} ${homePoints} - ${awayPoints} ${opponent ?? ''}`.trim()
              : `${team} ${awayPoints} - ${homePoints} ${opponent ?? ''}`.trim(),
          }
        : {}),
      ...(metadata.is_scoring_play === true ? { scoring: true } : {}),
      players: people.sort((a, b) => Math.abs(b.points ?? 0) - Math.abs(a.points ?? 0)),
    });
  }
  return out;
}

/** Basketball: a plain description, a clock, and clean per-play stats. */
function readBasketball(plays: SleeperPlay[], context: FeedContext, resolver: Resolver): FeedPlay[] {
  const out: FeedPlay[] = [];
  for (const play of plays) {
    const metadata = play.metadata ?? {};
    const description = str(metadata.description);
    if (!description) continue;
    const kind = str(metadata.play_type) ?? '';
    // Substitutions and period markers are not plays anyone scored on.
    if (kind === 'lineup_change' || kind === 'end_period' || kind === 'start_period') continue;

    const team = str(metadata.team);
    const people: FeedPlayPlayer[] = [];
    for (const row of play.play_stats ?? []) {
      const found = resolver.byId(String(row.player_id));
      if (!found) continue;
      const stats = translateStats(context.sport, row.stats);
      if (Object.keys(stats).length === 0) continue;
      people.push(player(found, stats, resolver, true));
    }
    if (people.length === 0) {
      for (const name of basketballNames(description)) {
        const found = resolver.byName(name);
        if (found && !people.some((entry) => entry.playerId === found.id)) {
          people.push(player(found, {}, resolver, false));
        }
      }
    }
    if (people.length === 0) continue;

    const game = resolver.gameFor(team);
    const homePoints = num(metadata.home_points);
    const awayPoints = num(metadata.away_points);
    const teamIsHome = game ? teamMatches(game.home.abbreviation, team) : false;

    out.push({
      id: `${play.game_id ?? ''}-${play.play_id}`,
      sport: context.sport,
      gameId: game?.id ?? String(play.game_id ?? ''),
      at: new Date(
        str(metadata.created) ? Date.parse(str(metadata.created) as string) : (play.time ?? Date.now()),
      ).toISOString(),
      description,
      ...(str(metadata.quarter_name) ? { period: `Q${str(metadata.quarter_name)}` } : {}),
      ...(clockOf(metadata) ? { clock: clockOf(metadata) } : {}),
      ...(homePoints != null && awayPoints != null && game
        ? {
            scoreLine: teamIsHome
              ? `${game.home.abbreviation} ${homePoints} - ${awayPoints} ${game.away.abbreviation}`
              : `${game.away.abbreviation} ${awayPoints} - ${homePoints} ${game.home.abbreviation}`,
          }
        : {}),
      ...(num(metadata.scoring_points) ? { scoring: true } : {}),
      players: people.sort((a, b) => Math.abs(b.points ?? 0) - Math.abs(a.points ?? 0)),
    });
  }
  return out;
}

/**
 * Baseball, which needs more care than the others.
 *
 * Sleeper sends each player's running game line on every play rather than what
 * the play itself produced, so the numbers are differenced against that
 * player's previous appearance in the same game. Without that, a pitcher would
 * be credited with his whole night on every pitch.
 *
 * Innings pitched are written 5.1 and 5.2 to mean "and one out", so subtracting
 * them produces nonsense; `p_outs` is the clean integer and is what the scoring
 * table pays, so innings are discarded before the difference is taken.
 */
function readBaseball(plays: SleeperPlay[], context: FeedContext, resolver: Resolver): FeedPlay[] {
  const ordered = [...plays].sort((a, b) => {
    const left = num((a.metadata ?? {}).sequence) ?? a.time ?? 0;
    const right = num((b.metadata ?? {}).sequence) ?? b.time ?? 0;
    return left - right;
  });
  /** gameId|playerId -> that player's running line as last seen. */
  const running = new Map<string, Record<string, number>>();
  const out: FeedPlay[] = [];

  for (const play of ordered) {
    const metadata = play.metadata ?? {};
    const description = str(metadata.description);
    const game = String(play.game_id ?? '');

    const people: FeedPlayPlayer[] = [];
    for (const row of play.play_stats ?? []) {
      const raw = { ...(row.stats ?? {}) };
      delete raw.innings_pitched; // see the note above
      delete raw.at_bat; // a counter, not an event
      const key = `${game}|${row.player_id}`;
      const previous = running.get(key);
      running.set(key, raw);
      const found = resolver.byId(String(row.player_id));
      if (!found) continue;
      // The very first sighting has nothing to difference against, so it is
      // treated as the baseline rather than as a play worth a whole game.
      if (!previous) continue;
      const changed = deltaStats(previous, raw);
      const stats = translateStats(context.sport, changed);
      if (Object.keys(stats).length === 0) continue;
      people.push(player(found, stats, resolver, true));
    }
    if (!description || people.length === 0) continue;

    const half = str(metadata.half);
    const inning = num(metadata.inning_number);
    const homeTeam = str(metadata.home_team);
    const awayTeam = str(metadata.away_team);
    const homeRuns = num(metadata.home_runs);
    const awayRuns = num(metadata.away_runs);
    const contestGame = resolver.gameFor(homeTeam, awayTeam);

    out.push({
      id: `${game}-${play.play_id}`,
      sport: context.sport,
      gameId: contestGame?.id ?? game,
      at: new Date(play.time ?? Date.now()).toISOString(),
      description,
      ...(inning != null ? { period: `${half === 'T' ? 'T' : 'B'}${inning}` } : {}),
      ...(homeRuns != null && awayRuns != null && awayTeam && homeTeam
        ? { scoreLine: `${awayTeam} ${awayRuns} - ${homeRuns} ${homeTeam}` }
        : {}),
      players: people.sort((a, b) => Math.abs(b.points ?? 0) - Math.abs(a.points ?? 0)),
    });
  }
  return out;
}

/** Read a week of plays into feed rows for one contest. */
export function readPlays(plays: SleeperPlay[], context: FeedContext): FeedPlay[] {
  const resolver = buildResolver(context);
  const rows = statsAreCumulative(context.sport)
    ? readBaseball(plays, context, resolver)
    : context.sport === 'nba'
      ? readBasketball(plays, context, resolver)
      : readFootball(plays, context, resolver);
  // Newest first, which is how the feed is read.
  return rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** How many plays a contest keeps, so a long slate stays bounded. */
export const FEED_LIMIT = 300;

/**
 * Fold new plays into what the contest already had.
 *
 * Plays are keyed by id, so a play restated by the feed (a correction, or a
 * yardage fix) replaces the older copy rather than appearing twice.
 */
export function mergePlayFeed(existing: FeedPlay[] | undefined, fresh: FeedPlay[]): FeedPlay[] {
  if (fresh.length === 0) return existing ?? [];
  const byId = new Map<string, FeedPlay>();
  for (const play of existing ?? []) byId.set(play.id, play);
  for (const play of fresh) byId.set(play.id, play);
  return [...byId.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, FEED_LIMIT);
}
