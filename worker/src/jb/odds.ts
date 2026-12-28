/**
 * One odds budget for both sites.
 *
 * Jaren's Bets and Fantasy Contests each sat on a free odds plan of their own:
 * The Odds API (500 credits a month) and SportsGameOdds (2,500 events a
 * month). This worker is now the only thing that spends either. It keeps one
 * ledger, paces each month's credits evenly across its days, shares what one
 * site leaves unused, and refuses a call that would go over — so neither site
 * can ever be the reason the other runs dry, and neither plan is ever exceeded.
 *
 * The ledger lives in Jaren's Bets' project: app_settings/odds_budget.
 */
import { getDoc, patchDoc, type Change } from '../firestore';
import { JB } from './push';

const TOA = 'https://api.the-odds-api.com/v4';
const TOA_KEY = '370bfb0e8958dcfc4e4880fedfb548b1';
const SGO = 'https://api.sportsgameodds.com/v2';
const SGO_KEY = 'bf25a8f2a4d5e93017d51a9deebc647c';
const LEDGER = 'app_settings/odds_budget';

/** Credits Jaren's Bets typically needs in a day; Fantasy Contests may only borrow above this. */
export const JB_DAILY_RESERVE = 12;
/** Events SportsGameOdds must keep in hand before a call; one call can return dozens. */
export const SGO_FLOOR = 60;

export type Site = 'jb' | 'fc';

export interface Ledger {
  month: string;
  day: string;
  /** The Odds API credits left when today began, by its own count. */
  dayStart: number;
  /** Credits spent today through this worker. */
  daySpent: number;
  remaining: number;
  used: number;
  sgoUsed: number;
  sgoLimit: number;
  sgoAt: number;
  bySite: Record<string, number>;
  at: number;
  lastSkip?: string;
}

function pt(now: number): { day: string; month: string; daysLeft: number } {
  const day = new Date(now).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { day, month: day.slice(0, 7), daysLeft: last - d + 1 };
}

/** How many credits may be spent today, pacing what is left over the days left. */
export function allowanceToday(l: Ledger, now: number): number {
  return Math.floor(l.dayStart / Math.max(1, pt(now).daysLeft));
}

/**
 * May this call be made? Jaren's Bets spends against the day's allowance; a
 * Fantasy Contests fallback only from what is left above Jaren's daily reserve.
 */
export function mayspend(l: Ledger, cost: number, site: Site, now: number): boolean {
  if (cost > l.remaining) return false;
  const room = allowanceToday(l, now) - l.daySpent;
  return site === 'jb' ? cost <= room : cost <= room - JB_DAILY_RESERVE;
}

function blank(now: number): Ledger {
  const p = pt(now);
  return { month: p.month, day: p.day, dayStart: 0, daySpent: 0, remaining: 0, used: 0, sgoUsed: 0, sgoLimit: 2500, sgoAt: 0, bySite: {}, at: 0 };
}

export async function readLedger(now = Date.now()): Promise<Ledger> {
  const snap = await getDoc(LEDGER, JB);
  const l = { ...blank(now), ...(snap.data as unknown as Partial<Ledger>) } as Ledger;
  l.bySite = { ...(l.bySite ?? {}) };
  const p = pt(now);
  // Where the plan really stands, every run (/sports costs nothing). Credits
  // spent outside this worker — a manual pull in an app, Diamond IQ's MLB
  // props on GitHub — show up as a drop, and count against today too.
  const r = await fetch(`${TOA}/sports?apiKey=${TOA_KEY}`);
  const rem = Number(r.headers.get('x-requests-remaining'));
  const used = Number(r.headers.get('x-requests-used'));
  const newDay = l.day !== p.day || !l.at;
  if (l.month !== p.month) l.bySite = {};
  if (Number.isFinite(rem)) {
    const drop = l.at && l.month === p.month ? l.remaining - rem : 0;
    if (drop > 0 && !newDay) {
      l.daySpent += drop;
      l.bySite.other = (l.bySite.other ?? 0) + drop;
    } else if (drop > 0) {
      l.bySite.other = (l.bySite.other ?? 0) + drop;
    }
    l.remaining = rem;
  }
  if (Number.isFinite(used)) l.used = used;
  l.month = p.month;
  if (newDay) {
    l.day = p.day;
    l.dayStart = l.remaining;
    l.daySpent = 0;
  }
  l.at = now;
  return l;
}

/** Write the ledger back. Callers save once, after their paid calls. */
export async function saveLedger(l: Ledger): Promise<void> {
  const keys: (keyof Ledger)[] = ['month', 'day', 'dayStart', 'daySpent', 'remaining', 'used', 'sgoUsed', 'sgoLimit', 'sgoAt', 'bySite', 'at', 'lastSkip'];
  await patchDoc(LEDGER, keys.filter((k) => l[k] !== undefined).map((k) => [[k], l[k]] as Change), undefined, JB);
}

/** The Odds API's own count after a call, which is the truth. */
function noteToa(l: Ledger, r: Response, site: Site, cost: number, now: number): void {
  const rem = Number(r.headers.get('x-requests-remaining'));
  const used = Number(r.headers.get('x-requests-used'));
  const last = Number(r.headers.get('x-requests-last'));
  const spent = Number.isFinite(last) ? last : cost;
  if (Number.isFinite(rem)) l.remaining = rem;
  if (Number.isFinite(used)) l.used = used;
  l.daySpent += spent;
  l.bySite[site] = (l.bySite[site] ?? 0) + spent;
  l.at = now;
}

/**
 * A paid call to The Odds API, made only if the budget allows it. Returns the
 * parsed body, or `null` with the reason recorded when the budget says no.
 */
export async function toaPaid<T>(
  l: Ledger,
  path: string,
  params: Record<string, string>,
  cost: number,
  site: Site,
  now = Date.now(),
): Promise<{ body: T | null; skipped?: string }> {
  if (!mayspend(l, cost, site, now)) {
    l.lastSkip = `${new Date(now).toISOString()} ${site} ${path}: ${cost} credit(s) would pass today's allowance of ${allowanceToday(l, now)} (${l.daySpent} spent, ${l.remaining} left this month)`;
    return { body: null, skipped: 'daily odds budget spent' };
  }
  const q = new URLSearchParams({ ...params, apiKey: TOA_KEY });
  const r = await fetch(`${TOA}${path}?${q}`);
  noteToa(l, r, site, cost, now);
  if (!r.ok) throw new Error(`odds API ${r.status}`);
  return { body: (await r.json()) as T };
}

/** The Odds API's events list: the schedule, free of charge. */
export async function toaEvents(sport: string): Promise<{ id: string; commence_time: string; home_team: string; away_team: string }[]> {
  const r = await fetch(`${TOA}/sports/${sport}/events?apiKey=${TOA_KEY}`);
  if (!r.ok) throw new Error(`odds events ${r.status}`);
  return (await r.json()) as { id: string; commence_time: string; home_team: string; away_team: string }[];
}

/* ------------------------------------------- Fantasy Contests: spreads -- */

const HOME_SPREAD = 'points-home-game-sp-home';
const TOA_SPORT: Record<string, string> = { NFL: 'americanfootball_nfl', NCAAF: 'americanfootball_ncaaf', MLB: 'baseball_mlb', NBA: 'basketball_nba' };

interface SgoEvent {
  status?: { startsAt?: string };
  teams?: { home?: { names?: { long?: string; short?: string } }; away?: { names?: { long?: string; short?: string } } };
  odds?: Record<string, { bookSpread?: string; byBookmaker?: Record<string, { spread?: string; available?: boolean }> }>;
}

/** SportsGameOdds' own count of events used this month (refreshed at most hourly). */
async function sgoUsage(l: Ledger, now: number): Promise<void> {
  if (now - (l.sgoAt || 0) < 60 * 60 * 1000) return;
  try {
    const r = await fetch(`${SGO}/account/usage?apiKey=${SGO_KEY}`);
    const j = (await r.json()) as { data?: { rateLimits?: { 'per-month'?: { 'max-entities'?: number | string; 'current-entities'?: number } } } };
    const m = j.data?.rateLimits?.['per-month'];
    if (m && typeof m['current-entities'] === 'number') l.sgoUsed = m['current-entities'];
    if (m && Number.isFinite(Number(m['max-entities']))) l.sgoLimit = Number(m['max-entities']);
    l.sgoAt = now;
  } catch {
    /* keep the last known count */
  }
}

/** The Odds API's spreads, reshaped so Fantasy Contests reads them exactly as it reads SportsGameOdds. */
export function toaToSgo(events: { commence_time: string; home_team: string; away_team: string; bookmakers?: { key: string; markets?: { key: string; outcomes?: { name: string; point?: number }[] }[] }[] }[]): SgoEvent[] {
  return events.map((ev) => {
    const dk = (ev.bookmakers ?? []).find((b) => b.key === 'draftkings') ?? (ev.bookmakers ?? [])[0];
    const sp = dk?.markets?.find((m) => m.key === 'spreads');
    const home = sp?.outcomes?.find((o) => o.name === ev.home_team);
    const by: Record<string, { spread?: string; available?: boolean }> = {};
    if (dk && home && home.point != null) by[dk.key] = { spread: String(home.point), available: true };
    const odds: NonNullable<SgoEvent['odds']> = {};
    if (Object.keys(by).length) odds[HOME_SPREAD] = { byBookmaker: by };
    return {
      status: { startsAt: ev.commence_time },
      teams: { home: { names: { long: ev.home_team } }, away: { names: { long: ev.away_team } } },
      odds,
    };
  });
}

/**
 * Spreads for Fantasy Contests: SportsGameOdds first, The Odds API when
 * SportsGameOdds is nearly spent and Jaren's Bets can spare the credit.
 */
export async function spreadsForFC(
  league: string,
  startsAfter: string,
  startsBefore: string,
  now = Date.now(),
): Promise<{ data: SgoEvent[]; source: 'sgo' | 'toa' | 'none'; note?: string }> {
  const l = await readLedger(now);
  await sgoUsage(l, now);
  if (l.sgoLimit - l.sgoUsed >= SGO_FLOOR) {
    const q = new URLSearchParams({ leagueID: league, startsAfter, startsBefore, oddID: HOME_SPREAD, limit: '100', apiKey: SGO_KEY });
    const r = await fetch(`${SGO}/events?${q}`);
    if (r.ok) {
      const j = (await r.json()) as { data?: SgoEvent[] };
      l.sgoUsed += (j.data ?? []).length; // one event, one entity
      l.bySite.fc_sgo = (l.bySite.fc_sgo ?? 0) + (j.data ?? []).length;
      await saveLedger(l);
      return { data: j.data ?? [], source: 'sgo' };
    }
  }
  if (!TOA_SPORT[league]) await saveLedger(l);
  const sport = TOA_SPORT[league];
  if (!sport) return { data: [], source: 'none', note: 'no fallback for ' + league };
  const got = await toaPaid<Parameters<typeof toaToSgo>[0]>(
    l,
    `/sports/${sport}/odds`,
    {
      regions: 'us',
      markets: 'spreads',
      oddsFormat: 'american',
      bookmakers: 'draftkings',
      commenceTimeFrom: `${startsAfter}T00:00:00Z`,
      commenceTimeTo: `${startsBefore}T00:00:00Z`,
    },
    1,
    'fc',
    now,
  );
  await saveLedger(l);
  if (!got.body) return { data: [], source: 'none', note: got.skipped };
  return { data: toaToSgo(got.body), source: 'toa' };
}
