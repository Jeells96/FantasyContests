/**
 * DraftKings lines for Jaren's Bets, bought on time from Cloudflare.
 *
 * These pulls used to run as GitHub Actions loading each app headless. Two
 * things broke them: GitHub fired the half-hourly job only every four to six
 * hours, so most games' buy windows passed unseen; and The Key and Icing built
 * their slate from ESPN, which refuses GitHub's servers. This runs every five
 * minutes from Cloudflare, which ESPN serves, and writes exactly the documents
 * each app already reads — same shape, same once-per-game rule, same Board
 * toggles (app_settings/dk_auto) and the same DK Pulls history.
 *
 * Every paid call goes through the shared budget (odds.ts).
 */
import { getDoc, patchDoc, project, type Change } from '../firestore';
import { JB, OWNER_KEY, alertUrl, enqueueJB, groupSummary, logAlert, type AlertGroup } from './push';
import { allowanceToday, readLedger, saveLedger, toaEvents, toaPaid, type Ledger } from './odds';

const NFLP = project('nflbets-45561', 'AIzaSyAznP57admgAtnJqnMu7uJ6WZYpYjrIP3g');

type Outcome = { name: string; description?: string; price?: number; point?: number };
type Market = { key: string; outcomes?: Outcome[] };
type OddsEvent = { id: string; commence_time: string; home_team: string; away_team: string; bookmakers?: { key: string; markets?: Market[] }[] };

/* ----------------------------------------------------------- time, in PT -- */

function ptDay(ms: number): string {
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}
function ptOffsetAt(ms: number): number {
  const d = new Date(ms);
  return Date.parse(d.toLocaleString('en-US', { timeZone: 'UTC' })) - Date.parse(d.toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }));
}
function ptWallClock(ms: number, h: number, m: number): number {
  const [y, mo, d] = ptDay(ms).split('-').map(Number);
  return Date.UTC(y, mo - 1, d, h, m) + ptOffsetAt(ms);
}
function isPtSunday(ms: number): boolean {
  return new Date(ms).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' }) === 'Sun';
}
function nextTick(t: number): number {
  const top = Math.floor(t / 3600000) * 3600000;
  if (t <= top + 5 * 60000) return top + 5 * 60000;
  if (t <= top + 35 * 60000) return top + 35 * 60000;
  return top + 3600000 + 5 * 60000;
}
/** Gridline's buy time, identical to the app's dkPullAt: Sunday slate at 9:05 AM PT, else a :05/:35 tick 10–45 min out. */
export function nflPullAt(startMs: number): number | null {
  if (!startMs) return null;
  if (isPtSunday(startMs)) {
    const t = nextTick(ptWallClock(startMs, 9, 0));
    if (t <= startMs - 10 * 60000) return t;
  }
  const from = startMs - 45 * 60000, to = startMs - 10 * 60000;
  const top = Math.floor(from / 3600000) * 3600000;
  for (let i = 0; i < 3; i += 1) {
    const a = top + i * 3600000 + 5 * 60000, b = top + i * 3600000 + 35 * 60000;
    if (a >= from && a <= to) return a;
    if (b >= from && b <= to) return b;
  }
  return null;
}

/* ------------------------------------------------- shared storage helpers -- */

/** The apps store `{ data: <JSON>, t: <ISO> }` per document. */
async function readJsonDoc(path: string): Promise<Record<string, unknown> | null> {
  const snap = await getDoc(path, NFLP);
  const s = snap.data.data;
  return typeof s === 'string' ? (JSON.parse(s) as Record<string, unknown>) : null;
}
async function writeJsonDoc(path: string, obj: unknown): Promise<void> {
  await patchDoc(path, [[['data'], JSON.stringify(obj)], [['t'], new Date().toISOString()]], undefined, NFLP);
}

function detailStr(detail: { g: string; l: string[] }[]): string {
  if (!detail.length) return '';
  const out = detail.slice(0, 10).map((x) => {
    const lines = x.l.slice(0, 16);
    const extra = x.l.length - lines.length;
    if (extra > 0) lines.push('+ ' + extra + ' more market' + (extra > 1 ? 's' : ''));
    return { g: x.g, l: lines };
  });
  if (detail.length > 10) out.push({ g: '+ ' + (detail.length - 10) + ' more game(s)', l: [] });
  const s = JSON.stringify(out);
  return s.length > 1600 ? JSON.stringify(out.slice(0, 4)) : s;
}

/** One row in the Board's DK Pulls history (app_settings/dk_log), as the apps write it. */
async function logPull(app: string, what: string, games: string, calls: number | null, detail: { g: string; l: string[] }[]): Promise<void> {
  const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  await patchDoc(
    'app_settings/dk_log',
    [[['e', id], { a: app, t: Date.now(), w: what, g: games.slice(0, 300), c: calls == null ? '' : String(calls), d: detailStr(detail) }]],
    undefined,
    JB,
  );
}
async function noteCalls(app: 'nba' | 'hockey' | 'nfl', remaining: number): Promise<void> {
  await patchDoc('app_settings/dk_status', [[[app + 'Calls'], remaining], [[app + 'At'], Date.now()]] as Change[], undefined, JB);
}
/**
 * New DraftKings lines are announced ONLY with a bet worth making: one whose
 * bet type the app has graded at the Super Locks bar (80%+ over 20+ graded, in
 * its own published summary) and that passes the app's lock rule. Lines alone,
 * or leans in bet types that haven't earned it, send nothing at all.
 */
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const BET_PCT = 0.8, BET_MIN_N = 20;   // the Board's SL_MIN_PCT / SL_MIN_N
/** Bet types the app has graded at the bar, from its summary doc (nba/allTime, nhl/allTime). */
async function provenCats(path: string): Promise<Set<string>> {
  const out = new Set<string>();
  try {
    const d = await readJsonDoc(path);
    const cats = (d && d.cats) as Record<string, { hit?: number; n?: number }> | undefined;
    for (const [k, c] of Object.entries(cats ?? {})) if (c && c.n && c.n >= BET_MIN_N && (c.hit ?? 0) / c.n >= BET_PCT) out.add(k);
  } catch { /* unreadable summary: nothing is proven, nothing is sent */ }
  return out;
}
async function lockTh(path: string, key: string, def: number): Promise<number> {
  try {
    const d = await readJsonDoc(path);
    const v = d && (d.lockThresholds as Record<string, number> | undefined)?.[key];
    return typeof v === 'number' ? v : def;
  } catch { return def; }
}
async function announce(app: 'nba' | 'hockey' | 'nfl', name: string, groups: AlertGroup[]): Promise<void> {
  groups = groups.filter((g) => g.rows.length);
  const bets = groups.reduce((n, g) => n + g.rows.length, 0);
  if (!bets) return;   // no bet worth making: no notification
  const now = Date.now();
  const id = `lines-${app}-${now}`;
  const title = `${name} · ${plural(bets, 'bet', 'bets')} on new DraftKings lines`;
  await logAlert(id, { kind: 'lines', app, title, sub: `Bet types graded ${Math.round(BET_PCT * 100)}%+ all-time (min ${BET_MIN_N} graded).`, groups: groups.map((g) => ({ ...g, app })) }, now);
  await enqueueJB(id, {
    kind: 'lines',
    app,
    title,
    body: groupSummary(groups),
    url: alertUrl(id),
    tag: `lines-${app}`,
    createdAt: new Date(now).toISOString(),
  });
}

/** The app's published picks for today (nba/today, nhl/today), as stored. */
interface Lock { cat: string; gm?: string; desc?: string; metric?: number }
async function todaysLocks(path: string, date: string): Promise<Lock[]> {
  try {
    const d = await readJsonDoc(path);
    return d && d.date === date && Array.isArray(d.locks) ? (d.locks as Lock[]) : [];
  } catch {
    return [];
  }
}
const r1 = (x: number) => Math.round(x * 10) / 10;
/** Too close to call from rounded numbers: give the numbers, not a side. */
const CLOSE = 0.3;

/**
 * The Key's bets against these lines, by the app's own rules (dkUnitsFromRecord
 * in nba.html): ML value only when its win % beats DraftKings' implied price by
 * 3 points; the total and spread leans from its projected team points.
 */
type NbaLines = { mlHome: number | null; mlAway: number | null; spreadHome: number | null; total: number | null };
export function nbaBetLine(gm: string, e: NbaLines, locks: Lock[]): string {
  const [aw, hm] = gm.split('@');
  const b = nbaBets(gm, e, locks);
  const bets = [b.ml, b.spread, b.total].filter(Boolean);
  const dkLine = [e.spreadHome != null ? `${hm} ${sg(e.spreadHome)}` : '', e.total != null ? `O/U ${e.total}` : ''].filter(Boolean).join(', ');
  return bets.length ? `${aw} @ ${hm}: ${bets.join(' · ')}` : `${aw} @ ${hm}: DK ${dkLine || 'lines'} (no edge to list)`;
}
/** The same bets, one per kind, for grouping. */
export function nbaBets(gm: string, e: NbaLines, locks: Lock[], mlTh = 0): { ml?: string; spread?: string; total?: string } {
  const [aw, hm] = gm.split('@');
  const mine = locks.filter((l) => l.gm === gm);
  const win = mine.find((l) => l.cat === 'winner');
  const pts = (ab: string) => {
    const l = mine.find((x) => x.cat === 'teamPts' && String(x.desc || '').startsWith(ab + ' points '));
    const m = l && String(l.desc).match(/points ([\d.]+)/);
    return m ? Number(m[1]) : null;
  };
  const ph = pts(hm), pa = pts(aw);
  const out: { ml?: string; spread?: string; total?: string } = {};
  if (win && win.metric != null && win.metric >= mlTh && e.mlHome != null && e.mlAway != null) {
    const ab = String(win.desc || '').replace(/^winner\s+/, '').trim();
    const imp = (p: number) => (p < 0 ? -p / (-p + 100) : 100 / (p + 100));
    const dk = imp(ab === hm ? e.mlHome : e.mlAway);
    if (win.metric / 100 > dk + 0.03) out.ml = `${ab} ML (${win.metric}% vs DK ${Math.round(dk * 100)}%)`;
  }
  if (e.spreadHome != null && ph != null && pa != null) {
    const margin = r1(ph - pa);
    if (Math.abs(margin + e.spreadHome) >= CLOSE) {
      const home = margin > -e.spreadHome;
      out.spread = `${home ? hm : aw} ${sg(home ? e.spreadHome : -e.spreadHome)}`;
    }
  }
  if (e.total != null && ph != null && pa != null) {
    const tot = r1(ph + pa);
    if (Math.abs(tot - e.total) >= CLOSE) out.total = `${tot > e.total ? 'OVER' : 'UNDER'} ${e.total} (proj ${tot})`;
  }
  return out;
}

const sg = (v: number | null | undefined) => (v == null ? '?' : (v > 0 ? '+' : '') + v);
const lastWord = (x: string) => String(x || '').trim().split(' ').pop() || '';
function dkOf(ev: OddsEvent) {
  return (ev.bookmakers ?? []).find((b) => b.key === 'draftkings');
}
function rawOf(markets: Market[]) {
  return markets.reduce<Record<string, unknown>>((o, m) => {
    o[m.key] = (m.outcomes ?? []).map((x) => ({ n: x.name, d: x.description || '', p: x.price ?? null, pt: x.point ?? null }));
    return o;
  }, {});
}
function priceOf(m: Market | undefined, team: string): number | null {
  const o = m?.outcomes?.find((x) => x.name === team);
  return o && o.price != null ? o.price : null;
}

/* --------------------------------------------------------- ESPN slates -- */

interface SlateGame {
  id: string;
  start: number;
  /** ESPN calls it final. */
  done: boolean;
  home: { name: string; abbr: string };
  away: { name: string; abbr: string };
}
/** One read of each scoreboard per run, shared by buying and grading. */
const slates = new Map<string, Promise<SlateGame[]>>();
function espnSlate(sportPath: string, day: string): Promise<SlateGame[]> {
  const key = sportPath + '|' + day;
  if (!slates.has(key)) slates.set(key, readSlate(sportPath, day));
  return slates.get(key)!;
}
async function readSlate(sportPath: string, day: string): Promise<SlateGame[]> {
  const r = await fetch(`https://site.api.espn.com/apis/site/v2/sports/${sportPath}/scoreboard?dates=${day.replace(/-/g, '')}`);
  if (!r.ok) throw new Error(`ESPN ${sportPath} ${r.status}`);
  const j = (await r.json()) as {
    events?: {
      id?: string;
      date?: string;
      status?: { type?: { completed?: boolean } };
      competitions?: { competitors?: { homeAway: string; team: { displayName: string; abbreviation?: string; shortDisplayName?: string } }[] }[];
    }[];
  };
  const out: SlateGame[] = [];
  for (const ev of j.events ?? []) {
    const cs = ev.competitions?.[0]?.competitors ?? [];
    const h = cs.find((c) => c.homeAway === 'home'), a = cs.find((c) => c.homeAway === 'away');
    if (!h || !a) continue;
    out.push({
      id: String(ev.id ?? ''),
      start: ev.date ? Date.parse(ev.date) : 0,
      done: ev.status?.type?.completed === true,
      home: { name: h.team.displayName, abbr: h.team.abbreviation || h.team.shortDisplayName || '?' },
      away: { name: a.team.displayName, abbr: a.team.abbreviation || a.team.shortDisplayName || '?' },
    });
  }
  return out;
}

/* ------------------------------------------------------------ attempts -- */

/**
 * What this worker already tried to buy. A game DraftKings has not priced yet
 * would otherwise be paid for again every five minutes; once tried, it waits.
 */
type Tried = Record<string, number>;
const TRY_AGAIN_MS = 30 * 60000;
function untried(tried: Tried, key: string, now: number): boolean {
  return !(tried[key] && now - tried[key] < TRY_AGAIN_MS);
}

/* --------------------------------------------------------- NBA and NHL -- */

/**
 * The window is 10–45 minutes before the start. The worker waits until the
 * first unbought game is about 20 minutes out, then buys every game still in
 * the window with that one call — so games starting close together share a
 * call, and the free credits stretch over as many games as possible.
 */
const BUY_BY_MS = 20 * 60000;

const GAME_LINES = { regions: 'us', markets: 'h2h,spreads,totals', oddsFormat: 'american', bookmakers: 'draftkings' };

/** The Key (NBA): a game enters its window 10–45 min before tip and is bought once. */
async function buyNBA(l: Ledger, now: number, tried: Tried): Promise<string> {
  const date = ptDay(now);
  const games = await espnSlate('basketball/nba', date);
  if (!games.length) return 'no NBA games ' + date;
  const cur = await readJsonDoc('nba_dk/' + date);
  const existing = ((cur && cur.games) || {}) as Record<string, unknown>;
  const key = (g: SlateGame) => g.away.abbr + '@' + g.home.abbr;
  const inWin = games.filter((g) => g.start > now + 10 * 60000 && g.start <= now + 45 * 60000 && !existing[key(g)] && untried(tried, `nba-${date}-${key(g)}`, now));
  if (!inWin.length) return 'no NBA game in its window';
  if (!inWin.some((g) => g.start <= now + BUY_BY_MS)) return `NBA: ${inWin.length} game(s) in the window, buying nearer tip`;
  const eligible = new Set(inWin.map(key));
  for (const g of inWin) tried[`nba-${date}-${key(g)}`] = now;
  const got = await toaPaid<OddsEvent[]>(l, '/sports/basketball_nba/odds', GAME_LINES, 3, 'jb', now);
  if (!got.body) return 'NBA skipped — ' + got.skipped;
  const snap = { ...existing };
  const fresh: string[] = [], detail: { g: string; l: string[] }[] = [];
  for (const ev of got.body) {
    if (ptDay(Date.parse(ev.commence_time)) !== date) continue;
    const g =
      games.find((x) => x.home.name === ev.home_team && x.away.name === ev.away_team) ??
      games.find((x) => ev.home_team.includes(lastWord(x.home.name)) && ev.away_team.includes(lastWord(x.away.name)));
    if (!g) continue;
    const gm = key(g);
    const bk = dkOf(ev);
    if (!bk || !eligible.has(gm) || snap[gm]) continue;
    const mk = (k: string) => bk.markets?.find((m) => m.key === k);
    const h2h = mk('h2h'), sp = mk('spreads'), tot = mk('totals');
    const mlH = priceOf(h2h, ev.home_team), mlA = priceOf(h2h, ev.away_team);
    const spO = sp?.outcomes?.find((x) => x.name === ev.home_team);
    const tO = tot?.outcomes?.find((x) => x.name === 'Over');
    let favAb: string | null = null, favPrice: number | null = null;
    if (mlH != null && mlA != null) {
      if (mlH <= mlA) { favAb = g.home.abbr; favPrice = mlH; } else { favAb = g.away.abbr; favPrice = mlA; }
    }
    snap[gm] = {
      gm, mlHome: mlH, mlAway: mlA,
      spreadHome: spO && spO.point != null ? spO.point : null,
      total: tO && tO.point != null ? tO.point : null,
      favAb, favPrice, home: ev.home_team, away: ev.away_team, raw: rawOf(bk.markets ?? []),
    };
    fresh.push(gm);
    const ls: string[] = [];
    if (mlH != null || mlA != null) ls.push(`Moneyline ${g.away.abbr} ${sg(mlA)} / ${g.home.abbr} ${sg(mlH)}`);
    if (spO && spO.point != null) ls.push(`Spread ${g.home.abbr} ${sg(spO.point)}`);
    if (tO && tO.point != null) ls.push(`O/U ${tO.point}`);
    detail.push({ g: `${g.away.abbr} @ ${g.home.abbr}`, l: ls });
  }
  await writeJsonDoc('nba_dk/' + date, { date, fetched: new Date().toISOString(), games: snap });
  await noteCalls('nba', l.remaining);
  if (fresh.length) {
    await logPull('nba', fresh.length + ' game(s) · moneyline, spread, total', fresh.join(', '), l.remaining, detail);
    const proven = await provenCats('nba/allTime');
    if (proven.has('dkML') || proven.has('dkSpread') || proven.has('dkTotal')) {
    const locks = await todaysLocks('nba/today', date);
    const dkTh = await lockTh('nba/lockcfg', 'dk', 0);
    const per = fresh.map((gm) => ({ g: gm.replace('@', ' @ '), b: nbaBets(gm, snap[gm] as NbaLines, locks, dkTh) }));
    // spread/total leans carry no chance here, so they count only while the app's DK bar is "any lean"
    const ok = { ml: proven.has('dkML'), spread: proven.has('dkSpread') && dkTh <= 0, total: proven.has('dkTotal') && dkTh <= 0 };
    const rows = (k: 'ml' | 'spread' | 'total') => (ok[k] ? per.filter((x) => x.b[k]).map((x) => `${x.b[k]} · ${x.g}`) : []);
    const ml = rows('ml'), spread = rows('spread'), total = rows('total');
    await announce('nba', 'The Key', [
      { label: plural(ml.length, 'moneyline value', 'moneyline values'), rows: ml },
      { label: plural(spread.length, 'spread side', 'spread sides'), rows: spread },
      { label: plural(total.length, 'over/under', 'overs/unders'), rows: total },
    ]);
    }
  }
  return `NBA: ${fresh.length} new game(s) stored`;
}

/** Icing (NHL): same rule, its own document shape. */
async function buyNHL(l: Ledger, now: number, tried: Tried): Promise<string> {
  const date = ptDay(now);
  const games = await espnSlate('hockey/nhl', date);
  if (!games.length) return 'no NHL games ' + date;
  const nameToAb: Record<string, string> = {};
  for (const g of games) { nameToAb[g.home.name] = g.home.abbr; nameToAb[g.away.name] = g.away.abbr; }
  const toAb = (name: string) => nameToAb[name] ?? (() => { const k = Object.keys(nameToAb).find((x) => lastWord(x) === lastWord(name)); return k ? nameToAb[k] : null; })();
  const cur = await readJsonDoc('nhl_dk/' + date);
  const existing = ((cur && cur.games) || {}) as Record<string, unknown>;
  const k = (g: SlateGame) => g.away.abbr + '@' + g.home.abbr;
  const inWin = games.filter((g) => g.start > now + 10 * 60000 && g.start <= now + 45 * 60000 && !existing[k(g)] && untried(tried, `nhl-${date}-${k(g)}`, now));
  if (!inWin.length) return 'no NHL game in its window';
  if (!inWin.some((g) => g.start <= now + BUY_BY_MS)) return `NHL: ${inWin.length} game(s) in the window, buying nearer puck drop`;
  const eligible = new Set(inWin.map(k));
  for (const g of inWin) tried[`nhl-${date}-${k(g)}`] = now;
  const got = await toaPaid<OddsEvent[]>(l, '/sports/icehockey_nhl/odds', GAME_LINES, 3, 'jb', now);
  if (!got.body) return 'NHL skipped — ' + got.skipped;
  const snap = { ...existing };
  const fresh: string[] = [], detail: { g: string; l: string[] }[] = [];
  for (const ev of got.body) {
    if (String(ev.commence_time).slice(0, 10) < date) continue;
    const hAb = toAb(ev.home_team), aAb = toAb(ev.away_team);
    if (!hAb || !aAb) continue;
    const gm = aAb + '@' + hAb;
    const bk = dkOf(ev);
    if (!eligible.has(gm) || snap[gm] || !bk) continue;
    const mk = (k: string) => bk.markets?.find((m) => m.key === k);
    const h2h = mk('h2h'), tot = mk('totals'), spr = mk('spreads');
    const tO = tot?.outcomes?.find((x) => x.name === 'Over');
    const sH = spr?.outcomes?.find((x) => x.name === ev.home_team);
    const mlH = priceOf(h2h, ev.home_team), mlA = priceOf(h2h, ev.away_team);
    snap[gm] = {
      gm, mlHome: mlH, mlAway: mlA, total: tO && tO.point != null ? tO.point : null,
      spreadHome: sH && sH.point != null ? sH.point : null, spHomeP: priceOf(spr, ev.home_team), spAwayP: priceOf(spr, ev.away_team),
      home: ev.home_team, away: ev.away_team, raw: rawOf(bk.markets ?? []),
    };
    fresh.push(gm);
    const ls: string[] = [];
    if (mlH != null || mlA != null) ls.push(`Moneyline ${aAb} ${sg(mlA)} / ${hAb} ${sg(mlH)}`);
    if (sH && sH.point != null) ls.push(`Puck line ${hAb} ${sg(sH.point)}` + (sH.price != null ? ` (${sg(sH.price)})` : ''));
    if (tO && tO.point != null) ls.push(`O/U ${tO.point}`);
    detail.push({ g: `${aAb} @ ${hAb}`, l: ls });
  }
  await writeJsonDoc('nhl_dk/' + date, { date, fetched: new Date().toISOString(), games: snap });
  await noteCalls('hockey', l.remaining);
  if (fresh.length) {
    await logPull('hockey', fresh.length + ' game(s) · moneyline, total, puck line', fresh.join(', '), l.remaining, detail);
    // Icing's own published game picks for these games — only bet types graded at the bar.
    const proven = await provenCats('nhl/allTime');
    const NAMES: Record<string, [string, string]> = { winner: ['winner', 'winners'], dkML: ['moneyline value', 'moneyline values'], dkTotal: ['over/under', 'overs/unders'], dkPuck: ['puck line', 'puck lines'] };
    const locks = Object.keys(NAMES).some((c) => proven.has(c)) ? await todaysLocks('nhl/today', date) : [];
    const groups: AlertGroup[] = Object.entries(NAMES).filter(([cat]) => proven.has(cat)).map(([cat, [one, many]]) => {
      const rows = locks.filter((x) => x.cat === cat && fresh.includes(String(x.gm))).map((x) => `${String(x.desc || '').trim()} · ${String(x.gm).replace('@', ' @ ')}`);
      return { label: plural(rows.length, one, many), rows };
    });
    await announce('hockey', 'Icing', groups);
  }
  return `NHL: ${fresh.length} new game(s) stored`;
}

/* ------------------------------------------------------------ Gridline -- */

const NFL_PROP_LBL: Record<string, string> = {
  player_pass_yds: 'pass yds', player_rush_yds: 'rush yds', player_reception_yds: 'rec yds',
  player_receptions: 'receptions', player_pass_tds: 'pass TDs', player_anytime_td: 'anytime TD',
};
function nflLines(home: string, away: string, mk: Record<string, Outcome[]>): string[] {
  const ls: string[] = [], aS = lastWord(away), hS = lastWord(home);
  const h = mk.h2h;
  if (h) { const H = h.find((o) => o.name === home), A = h.find((o) => o.name === away); if (H || A) ls.push(`Moneyline ${aS} ${sg(A?.price)} / ${hS} ${sg(H?.price)}`); }
  const sp = mk.spreads;
  if (sp) { const H2 = sp.find((o) => o.name === home); if (H2 && H2.point != null) ls.push(`Spread ${hS} ${sg(H2.point)}` + (H2.price != null ? ` (${sg(H2.price)})` : '')); }
  const t = mk.totals;
  if (t) { const O = t.find((o) => /over/i.test(o.name || '')); if (O && O.point != null) ls.push(`O/U ${O.point}`); }
  for (const k of Object.keys(NFL_PROP_LBL)) {
    for (const o of mk[k] ?? []) {
      if (k === 'player_anytime_td') { if (o.price != null) ls.push(`${o.description || o.name || '?'} anytime TD ${sg(o.price)}`); continue; }
      if (!/over/i.test(o.name || '') || o.point == null) continue;
      ls.push(`${o.description || '?'} ${NFL_PROP_LBL[k]} O/U ${o.point}` + (o.price != null ? ` (${sg(o.price)})` : ''));
    }
  }
  return ls;
}

/** Gridline (NFL): game lines in one call, then each game's props once, at the app's buy time. */
/** Props bought per run at most, so a full Sunday slate stays inside one run's 50 outside calls. */
const NFL_PROPS_PER_RUN = 8;

async function buyNFL(l: Ledger, now: number, tried: Tried): Promise<string> {
  const events = await toaEvents('americanfootball_nfl');
  const due = events.filter((e) => {
    const st = Date.parse(e.commence_time), t = nflPullAt(st);
    return t != null && t <= now && t > now - 3 * 60 * 60000 && st > now + 10 * 60000;
  });
  if (!due.length) return 'no NFL game at its buy time';
  const cfg = (await getDoc('gridline/config', NFLP)).data;
  let sel: string[] = [];
  try { sel = JSON.parse(String(cfg.dkMarkets ?? '[]')) as string[]; } catch { sel = []; }
  if (!sel.length) return 'NFL: no markets enabled in Gridline settings';
  const gameLines = sel.filter((m) => ['h2h', 'spreads', 'totals'].includes(m));
  const props = sel.filter((m) => m.startsWith('player_'));

  const prior = (await getDoc('gridline/dkOdds', NFLP)).data as { byEvent?: Record<string, { home?: string; away?: string; commenceTime?: string; markets?: Record<string, Outcome[]> }> };
  const byEvent = JSON.parse(JSON.stringify(prior.byEvent ?? {})) as NonNullable<typeof prior.byEvent>;
  const pulled: string[] = [], detail: { g: string; l: string[] }[] = [];
  const skips: string[] = [];

  // Game lines only when a game in this tick has none yet: one call covers the slate.
  const needLines = due.filter((e) => !byEvent[e.id]?.markets?.[gameLines[0]] && untried(tried, `nfl-lines-${e.id}`, now));
  if (gameLines.length && needLines.length) {
    for (const e of needLines) tried[`nfl-lines-${e.id}`] = now;
    const got = await toaPaid<OddsEvent[]>(
      l, '/sports/americanfootball_nfl/odds',
      { regions: 'us', markets: gameLines.join(','), oddsFormat: 'american', bookmakers: 'draftkings' },
      gameLines.length, 'jb', now,
    );
    if (!got.body) skips.push('game lines — ' + got.skipped);
    for (const ev of got.body ?? []) {
      const cur = byEvent[ev.id] ?? { markets: {} };
      cur.home = ev.home_team; cur.away = ev.away_team; cur.commenceTime = ev.commence_time;
      cur.markets = cur.markets ?? {};
      for (const m of dkOf(ev)?.markets ?? []) cur.markets[m.key] = m.outcomes ?? [];
      byEvent[ev.id] = cur;
      if (due.some((d) => d.id === ev.id)) {
        pulled.push(`${ev.away_team} @ ${ev.home_team}`);
        detail.push({ g: `${ev.away_team} @ ${ev.home_team}`, l: nflLines(ev.home_team, ev.away_team, cur.markets) });
      }
    }
  }
  // Props: per game, once.
  let propRuns = 0;
  for (const ev of props.length ? due : []) {
    const have = byEvent[ev.id]?.markets && props.some((k) => byEvent[ev.id]!.markets![k]);
    if (have || !untried(tried, `nfl-props-${ev.id}`, now)) continue;
    if (propRuns >= NFL_PROPS_PER_RUN) { skips.push('more props next run'); break; }
    propRuns += 1;
    tried[`nfl-props-${ev.id}`] = now;
    const got = await toaPaid<OddsEvent>(
      l, `/sports/americanfootball_nfl/events/${ev.id}/odds`,
      { regions: 'us', markets: props.join(','), oddsFormat: 'american', bookmakers: 'draftkings' },
      props.length, 'jb', now,
    );
    if (!got.body) { skips.push('props — ' + got.skipped); break; }
    const d = got.body;
    const cur = byEvent[ev.id] ?? { home: d.home_team, away: d.away_team, commenceTime: d.commence_time, markets: {} };
    cur.markets = cur.markets ?? {};
    for (const m of dkOf(d)?.markets ?? []) cur.markets[m.key] = m.outcomes ?? [];
    byEvent[ev.id] = cur;
    pulled.push(`${d.away_team} @ ${d.home_team} (props)`);
    detail.push({ g: `${d.away_team} @ ${d.home_team} · props`, l: nflLines(d.home_team, d.away_team, cur.markets) });
  }
  if (pulled.length) {
    await patchDoc('gridline/dkOdds', [[['fetchedAt'], now], [['reason'], 'auto'], [['byEvent'], byEvent]], undefined, NFLP);
    await noteCalls('nfl', l.remaining);
    await logPull('nfl', pulled.length + ' pull(s) · ' + sel.join(', '), pulled.join(', '), l.remaining, detail);
    // No alert here: Gridline's bets against these lines reach people through Super Locks once graded at the bar.
  }
  return `NFL: ${pulled.length} pull(s)` + (skips.length ? ' · skipped ' + skips.join('; ') : '');
}

/* ------------------------------------------------------------- the tick -- */

/**
 * Every five minutes: each league whose Board toggle is on buys what has come
 * due. One league failing never stops the others. The result is written to
 * app_settings/dk_worker so the Board can show what the last run did.
 */
/* ------------------------------------------------- GitHub, on time -- */

/**
 * Jaren's Bets grades and buys MLB props in GitHub Actions, whose own schedule
 * fires hours late. With a token (the worker secret GH_TOKEN, allowed to run
 * workflows on Jeells96/Jarens-Bets) the worker starts them itself, at the
 * moment they matter. GitHub's own schedules stay as the backstop.
 */
const REPO = 'Jeells96/Jarens-Bets';
const ghHeaders = (token: string) => ({ Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'jarens-push-worker', 'Content-Type': 'application/json' });

/** Start a workflow on main. Returns GitHub's status: 204 = started. */
export async function runWorkflow(token: string, file: string): Promise<number> {
  const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${file}/dispatches`, {
    method: 'POST', headers: ghHeaders(token), body: JSON.stringify({ ref: 'main' }),
  });
  return r.status;
}

/** Can this key still see the repo's workflows? (Free; GitHub keys expire.) */
export async function checkKey(token: string): Promise<number> {
  const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows?per_page=1`, { headers: ghHeaders(token) });
  return r.status;
}

/** MLB's buy window is 10–60 min before first pitch (Diamond IQ's own rule); start the run with time to spare. */
const MLB_START_BY_MS = 45 * 60000;

async function onTime(token: string | undefined, flags: Record<string, unknown>, l: Ledger, now: number, tried: Tried): Promise<string> {
  if (!token) return 'not set up — needs GH_TOKEN';
  const date = ptDay(now);
  const notes: string[] = [];
  // Once a day: does GitHub still take the key? If not, tell the owner once and stop here.
  if (!tried[`ghkey-${date}`]) {
    const st = await checkKey(token);
    if (st === 200) tried[`ghkey-${date}`] = now;
    else {
      if (!tried[`ghkey-alert-${date}`]) {
        tried[`ghkey-alert-${date}`] = now;
        await enqueueJB(`ghkey-${date}`, {
          kind: 'test', to: [OWNER_KEY],
          title: '\u26a0\ufe0f GitHub key needs replacing',
          body: `GitHub refused the worker\u2019s key (HTTP ${st}) \u2014 it has probably expired. Grading still runs on its regular timers, just not the moment games end. Make a new fine-grained key (Jarens-Bets, Actions: read and write) and save it in Cloudflare as GH-TOKEN.`,
          url: 'index.html', tag: 'ghkey', createdAt: new Date(now).toISOString(),
        });
      }
      return `GitHub refused the key (HTTP ${st}) \u2014 replace GH-TOKEN`;
    }
  }
  const once = async (key: string, file: string, why: string) => {
    if (tried[key]) return;
    const st = await runWorkflow(token, file);
    if (st === 204) tried[key] = now;
    notes.push(st === 204 ? `ran ${file} (${why})` : `FAILED to run ${file} (HTTP ${st})`);
  };
  const finished = (games: SlateGame[]) => {
    const todays = games.filter((g) => ptDay(g.start) === date);
    return todays.length > 0 && todays.every((g) => g.done);
  };
  // Grade the moment a day's last game is final.
  const leagues: [string, string, string][] = [['basketball/nba', 'grade_nba.yml', 'nba'], ['hockey/nhl', 'grade_hockey.yml', 'nhl'], ['football/nfl', 'grade_nfl.yml', 'nfl']];
  const month = Number(date.slice(5, 7));
  const mlbSeason = month >= 3 && month <= 11;
  for (const [path, file, tag] of leagues) {
    try {
      if (finished(await espnSlate(path, date))) await once(`grade-${tag}-${date}`, file, `${tag.toUpperCase()} ${date} all final`);
    } catch (e) {
      notes.push(`${tag}: ${(e as Error).message}`);
    }
  }
  if (mlbSeason) {
    try {
      const mlb = await espnSlate('baseball/mlb', date);
      if (finished(mlb)) {
        await once(`grade-mlb-${date}`, 'grade_premium.yml', `MLB ${date} all final`);
        await once(`grade-mlbfree-${date}`, 'grade_free.yml', `MLB ${date} all final`);
      }
      // Diamond IQ buys each game's props once, in its window; start that run on time.
      const due = mlb.filter((g) => !g.done && g.start > now + 10 * 60000 && g.start <= now + MLB_START_BY_MS && !tried[`mlbdk-${date}-${g.id}`]);
      if (flags.premiumOn === false) notes.push('MLB props off in Board settings');
      else if (due.length) {
        const room = allowanceToday(l, now) - l.daySpent;
        if (room < 3) {
          notes.push(`MLB props skipped — today's odds budget has ${Math.max(0, room)} credit(s) left`);
          l.lastSkip = `${new Date(now).toISOString()} jb MLB props: today's allowance spent`;
        } else {
          const key = `mlbdk-run-${date}-${due.map((g) => g.id).join('.')}`;
          await once(key, 'dk_pull.yml', `${due.length} MLB game(s) entering the window`);
          if (tried[key]) for (const g of due) tried[`mlbdk-${date}-${g.id}`] = now;
        }
      }
    } catch (e) {
      notes.push(`mlb: ${(e as Error).message}`);
    }
  }
  return notes.length ? notes.join('; ') : 'nothing due';
}

export async function dkTick(now = Date.now(), ghToken?: string): Promise<Record<string, string>> {
  slates.clear();
  const [flagsDoc, workerDoc] = await Promise.all([getDoc('app_settings/dk_auto', JB), getDoc('app_settings/dk_worker', JB)]);
  const flags = flagsDoc.data as Record<string, unknown>;
  const tried: Tried = {};
  for (const [key, at] of Object.entries((workerDoc.data.tried ?? {}) as Tried)) if (now - Number(at) < 2 * 86400000) tried[key] = Number(at);
  const l = await readLedger(now);
  const out: Record<string, string> = {};
  const run = async (name: string, on: boolean, fn: () => Promise<string>) => {
    if (!on) { out[name] = 'off in Board settings'; return; }
    try { out[name] = await fn(); } catch (e) { out[name] = 'ERROR ' + String((e as Error).message || e); }
  };
  await run('nfl', flags.nflOn !== false, () => buyNFL(l, now, tried));
  await run('nba', flags.nbaOn !== false, () => buyNBA(l, now, tried));
  await run('hockey', flags.hockeyOn !== false, () => buyNHL(l, now, tried));
  await run('github', true, () => onTime(ghToken, flags, l, now, tried));
  await Promise.all([
    saveLedger(l),
    patchDoc('app_settings/dk_worker', [[['t'], now], [['out'], out], [['remaining'], l.remaining], [['daySpent'], l.daySpent], [['tried'], tried]], undefined, JB),
  ]);
  return out;
}
