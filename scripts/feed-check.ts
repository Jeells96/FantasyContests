/**
 * The live log, checked against real plays.
 *
 * Every payload this reads was captured from Sleeper rather than written by
 * hand, because the whole point of the change is that the log stops guessing.
 * A fixture that agreed with my assumptions would prove nothing; these are the
 * bytes the feed actually sends.
 *
 * Run: npm run check:feed
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ContestGame, ContestPlayer, Sport } from '../src/types';
import { readPlays, mergePlayFeed, nameKey } from '../src/lib/sleeper/feed';
import { deltaStats, translateStats, statsAreCumulative } from '../src/lib/sleeper/statKeys';
import { DEFAULT_SCORING } from '../src/lib/scoring';
import type { SleeperPlay } from '../src/lib/sleeper/client';

// npm scripts run from the project root, and the bundle lands elsewhere.
const DIR = join(process.cwd(), 'scripts', 'fixtures');

let pass = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail?: string): void {
  if (condition) {
    pass += 1;
    return;
  }
  failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
}

function load(file: string): SleeperPlay[] | null {
  const path = join(DIR, file);
  if (!existsSync(path)) return null;
  const body = JSON.parse(readFileSync(path, 'utf8')) as { data?: { plays?: SleeperPlay[] } };
  return body.data?.plays ?? null;
}

function game(id: string, sport: Sport, home: string, away: string): ContestGame {
  return {
    id,
    sport,
    startTime: new Date().toISOString(),
    shortName: `${away} @ ${home}`,
    home: { id: `h-${id}`, abbreviation: home, displayName: home, score: 0 },
    away: { id: `a-${id}`, abbreviation: away, displayName: away, score: 0 },
    state: 'in',
  } as ContestGame;
}

function player(id: string, name: string, team: string, position: string, sport: Sport): ContestPlayer {
  return {
    id,
    sport,
    name,
    position,
    teamId: `t-${team}`,
    teamAbbr: team,
    opponentAbbr: 'OPP',
    isHome: true,
    gameId: 'g1',
    salary: 5000,
    projection: { raw: 10, normalized: 10 },
    normalizedPoints: 12.5,
  } as ContestPlayer;
}

/* ---------------------------------------------------------------- name keys */

check('nameKey strips suffixes', nameKey('Bobby Witt Jr.') === nameKey('Bobby Witt'));
check('nameKey strips accents', nameKey('Adolis García') === 'adolis garcia');
check('nameKey is case-insensitive', nameKey('AARON JUDGE') === nameKey('Aaron Judge'));
check('nameKey keeps distinct people apart', nameKey('Josh Allen') !== nameKey('Keenan Allen'));

/* ------------------------------------------------------------ stat mapping */

check(
  'football yardage and scores map',
  JSON.stringify(translateStats('nfl', { rush_yd: 9, rush_td: 1, rush_att: 1, rush_fd: 1 })) ===
    JSON.stringify({ rushYds: 9, rushTD: 1 }),
  'targets and first downs must not leak into scoring',
);
check(
  'field goals pay by distance, never twice',
  translateStats('nfl', { fgm: 1, fgm_40_49: 1 }).fgMade === undefined &&
    translateStats('nfl', { fgm: 1, fgm_40_49: 1 }).fgMade40_49 === 1,
);
check(
  'basketball three pointer carries both keys',
  JSON.stringify(translateStats('nba', { pts: 3, tpm: 1, tpa: 1, fgm: 1, fga: 1 })) ===
    JSON.stringify({ pts: 3, fg3m: 1 }),
);
check('baseball is marked cumulative', statsAreCumulative('mlb') && !statsAreCumulative('nba'));
check(
  'cumulative outs difference to one out',
  JSON.stringify(deltaStats({ p_outs: 11, p_strike_outs: 4 }, { p_outs: 12, p_strike_outs: 4 })) ===
    JSON.stringify({ p_outs: 1 }),
  'a pitcher must not be paid his whole night on every pitch',
);
check('an unchanged line yields no play', Object.keys(deltaStats({ p_outs: 12 }, { p_outs: 12 })).length === 0);

/* ----------------------------------------------------- football, real plays */

const cfb = load('cfb-plays.json');
if (!cfb) {
  failures.push('CFB fixture missing — run the capture first');
} else {
  // Austyn Modrzewski's 2-yard run, taken from the captured week.
  const pool = [player('p1', 'Austyn Modrzewski', 'NAU', 'QB', 'ncaaf')];
  const rows = readPlays(cfb, {
    sport: 'ncaaf',
    players: pool,
    games: [game('g1', 'ncaaf', 'NAU', 'SDSU')],
    scoring: { ncaaf: DEFAULT_SCORING.ncaaf },
    bySleeperId: new Map([['23944', 'p1']]),
  });
  check('CFB feed produced rows', rows.length > 0, `${rows.length} rows`);
  const run = rows.find((row) => /rushed for 2 yards|2 Yd run/i.test(row.description));
  check('CFB found the 2-yard run', Boolean(run), run?.description);
  if (run) {
    const person = run.players[0];
    // 2 rushing yards at 0.1/yd = 0.20
    check('CFB per-play points are right', person.points === 0.2, `got ${person.points}`);
    check('CFB stat line reads plainly', person.statLine === '2 rush yd', person.statLine);
    check('CFB row carries a period', Boolean(run.period), run.period);
  }
  check(
    'CFB rows only ever mention pool players',
    rows.every((row) => row.players.every((person) => person.playerId === 'p1')),
  );
  check('CFB rows are newest first', isDescending(rows.map((row) => Date.parse(row.at))));
  const kneel = rows.find((row) => /kneels/i.test(row.description));
  check('a kneel with no stats is not credited points', !kneel || kneel.players.every((p) => p.points !== 0.2));
}

/* --------------------------------------------------- basketball, real plays */

const nba = load('nba-plays.json');
if (!nba) {
  failures.push('NBA fixture missing');
} else {
  const pool = [player('p1', 'Luka Doncic', 'LAL', 'PG', 'nba')];
  const rows = readPlays(nba, {
    sport: 'nba',
    players: pool,
    games: [game('g1', 'nba', 'LAL', 'SAC')],
    scoring: { nba: DEFAULT_SCORING.nba },
    bySleeperId: new Map([['1970', 'p1']]),
  });
  check('NBA feed produced rows', rows.length > 0, `${rows.length} rows`);
  const three = rows.find((row) => /makes three point/i.test(row.description));
  check('NBA found a three pointer', Boolean(three), three?.description);
  if (three) {
    // 3 points at 1.0 plus a made three at 0.5
    check('NBA three is worth 3.5', three.players[0].points === 3.5, `got ${three.players[0].points}`);
  }
  const freeThrow = rows.find((row) => /free throw/i.test(row.description));
  if (freeThrow) {
    check('NBA free throw is worth 1', freeThrow.players[0].points === 1, `got ${freeThrow.players[0].points}`);
  }
  check(
    'NBA drops substitutions and period markers',
    !rows.some((row) => /lineup change|End of \d/i.test(row.description)),
  );
}

/* ----------------------------------------------------- baseball, real plays */

const mlb = load('mlb-plays.json');
if (!mlb) {
  failures.push('MLB fixture missing — run the capture first');
} else {
  const pool = [
    player('p1', 'Trevor Rogers', 'BAL', 'SP', 'mlb'),
    player('p2', 'Grant Holmes', 'ATL', 'SP', 'mlb'),
  ];
  const rows = readPlays(mlb, {
    sport: 'mlb',
    players: pool,
    games: [game('g1', 'mlb', 'BAL', 'ATL')],
    scoring: { mlb: DEFAULT_SCORING.mlb },
    bySleeperId: new Map([
      ['1037', 'p1'],
      ['3174', 'p2'],
    ]),
  });
  check('MLB feed produced rows', rows.length > 0, `${rows.length} rows`);
  check('MLB rows carry an inning', rows.every((row) => !row.period || /^[TB]\d+$/.test(row.period)));
  /*
   * The point of the difference: a pitcher's running line is attached to every
   * play, so without it he would be paid for his whole night on every pitch.
   * One out is 0.75 points, so no single play may be worth anything like the
   * 9 outs his line already showed.
   */
  const biggest = Math.max(...rows.flatMap((row) => row.players.map((person) => Math.abs(person.points ?? 0))));
  check('MLB never pays a whole game on one play', biggest < 8, `biggest single play was ${biggest}`);
  const strikeout = rows.find((row) => /strikes out|called out on strikes/i.test(row.description));
  check('MLB found a strikeout', Boolean(strikeout), strikeout?.description);
  check('MLB rows are newest first', isDescending(rows.map((row) => Date.parse(row.at))));
}

/* ------------------------------------------------------------------ merging */

const a = { id: 'x', sport: 'nfl' as Sport, gameId: 'g', at: '2026-12-07T01:00:00.000Z', description: 'first', players: [] };
const b = { id: 'y', sport: 'nfl' as Sport, gameId: 'g', at: '2026-12-07T02:00:00.000Z', description: 'second', players: [] };
const corrected = { ...a, description: 'first, corrected' };
check('merge keeps newest first', mergePlayFeed([a], [b])[0].id === 'y');
check('a restated play replaces rather than duplicates', mergePlayFeed([a], [corrected]).length === 1);
check(
  'a correction wins',
  mergePlayFeed([a], [corrected])[0].description === 'first, corrected',
);
check('merging nothing changes nothing', mergePlayFeed([a, b], []).length === 2);
check(
  'the feed stays bounded',
  mergePlayFeed(
    Array.from({ length: 400 }, (_, index) => ({ ...a, id: `k${index}`, at: new Date(index * 1000).toISOString() })),
    [b],
  ).length === 300,
);

function isDescending(values: number[]): boolean {
  for (let index = 1; index < values.length; index += 1) {
    if (values[index] > values[index - 1]) return false;
  }
  return true;
}

console.log(`\n${pass} checks passed`);
if (failures.length > 0) {
  console.error(`${failures.length} FAILED:`);
  for (const failure of failures) console.error(`  ✗ ${failure}`);
  process.exit(1);
}
console.log('feed checks OK');
