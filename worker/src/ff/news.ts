/**
 * Player-news alerts for the fantasy football league site
 * (https://jeells96.github.io/Fantasy-Football/), sent by this same worker.
 *
 * Built to cost as close to nothing as possible, because it is the least important
 * thing this worker does:
 *
 *   - It takes one run an hour of the five-minute schedule (FF_MINUTE) instead of
 *     adding a trigger, so it adds no wake-ups at all, has that run's own allowance of
 *     outside calls, and never crowds out Fantasy Contests or Jaren's Bets.
 *   - Each run asks Sleeper (free, no account) for the league's rosters and for news
 *     published in the last hour on rostered players: about seven calls, and no
 *     Firebase at all.
 *   - Only when there is news does it read ONE document, config/ff-news, to learn who
 *     wants it. A quiet hour costs no reads; an hour with news costs one.
 *   - It writes only to forget a phone whose subscription has died.
 *
 *   config/ff-news (in this worker's own project, under the open config rules)
 *     enabled            false = the league switched alerts off; nothing is sent
 *     subs.{deviceId}    { endpoint, keys, deviceId, rid, muted: { playerId: true }, at }
 *
 * A phone is told only about players on its own team (rid), minus any it muted, and
 * the notification opens that player's news on the league site.
 */
import { sendPush, type PushSubscriptionRecord } from '../../../src/lib/push/webpush';
import { DELETE, getDoc, patchDoc, type Change } from '../firestore';

/**
 * The minute of each hour this runs: the five-minute ruled-out run at :40 is handed to
 * it (the account is at the free plan's limit of five cron triggers, so it borrows a run
 * instead of adding one). The window is the hour before, so nothing is missed.
 */
export const FF_MINUTE = 40;

const DOC = 'config/ff-news';
const SITE = 'https://jeells96.github.io/Fantasy-Football/';
const SLEEPER = 'https://api.sleeper.app/v1';
const GRAPHQL = 'https://sleeper.com/graphql';
/** The commissioner's Sleeper account; the league is found through it, so a new season needs no edit. */
const OWNER_USER_ID = '1039993023658221568';
const LEAGUE_NAME_MATCH = 'dynasty';
/** Players asked about per news query; four or five queries cover a whole league. */
const PER_QUERY = 70;
/** Notifications per phone per hour; anything beyond becomes one "more news" note. */
const PER_DEVICE = 3;
/** Stories carried inside a grouped notification, so each lands in the phone's log (push payloads are capped at 4 KB). */
const MORE_ITEMS = 8;
/** Sends per run, well inside the free plan's 50 outside calls with the Sleeper calls above. */
const MAX_SENDS = 30;

type Sub = PushSubscriptionRecord & { deviceId: string; rid?: string; muted?: Record<string, boolean> };
interface Story {
  pid: string;
  name: string;
  title: string;
  description: string;
  published: number;
}
export interface Keys {
  publicKey: string;
  privateKey: string;
  subject: string;
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return (await response.json()) as T;
}

/** This season's league: the commissioner's league whose name says dynasty. */
async function findLeague(): Promise<string | null> {
  const state = await json<{ season?: string; league_season?: string }>(`${SLEEPER}/state/nfl`);
  const season = state.league_season || state.season;
  const leagues = await json<{ league_id: string; name?: string }[]>(`${SLEEPER}/user/${OWNER_USER_ID}/leagues/nfl/${season}`);
  const hit = (leagues || []).find((l) => String(l.name || '').toLowerCase().includes(LEAGUE_NAME_MATCH)) || (leagues || [])[0];
  return hit ? hit.league_id : null;
}

/** News published in [from, to) on any of these players. */
async function newsFor(pids: string[], from: number, to: number): Promise<Story[]> {
  const out: Story[] = [];
  for (let i = 0; i < pids.length; i += PER_QUERY) {
    const chunk = pids.slice(i, i + PER_QUERY);
    const query = '{' + chunk.map((p) => `n${p}: get_player_news(sport:"nfl",player_id:"${p}",limit:2){metadata published}`).join(' ') + '}';
    const body = await json<{ data?: Record<string, { metadata?: Record<string, string>; published?: number }[] | null> }>(GRAPHQL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    });
    for (const pid of chunk) {
      for (const n of body.data?.[`n${pid}`] ?? []) {
        const published = Number(n.published) || 0;
        if (published < from || published >= to) continue;
        const md = n.metadata ?? {};
        if (!md.title && !md.description) continue;
        out.push({ pid, name: md.player_name || '', title: md.title || '', description: md.description || '', published });
      }
    }
  }
  return out.sort((a, b) => b.published - a.published);
}

function clip(text: string, n: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
}

/**
 * One hourly run. `scheduledTime` is when the cron fired; the window is the hour before
 * it, so consecutive runs cover every minute exactly once without remembering anything.
 */
export async function ffNewsTick(keys: Keys, scheduledTime: number): Promise<Record<string, number>> {
  const result = { stories: 0, devices: 0, delivered: 0, failed: 0, gone: 0 };
  const to = scheduledTime;
  const from = to - 60 * 60 * 1000;

  const leagueId = await findLeague();
  if (!leagueId) return result;
  const rosters = await json<{ roster_id: number; players?: string[] | null }[]>(`${SLEEPER}/league/${leagueId}/rosters`);
  const ownerOf: Record<string, string> = {};
  for (const r of rosters || []) for (const p of r.players || []) ownerOf[String(p)] = String(r.roster_id);
  const pids = Object.keys(ownerOf).filter((p) => /^\d+$/.test(p)); // team defenses carry no news
  if (!pids.length) return result;

  const stories = await newsFor(pids, from, to);
  result.stories = stories.length;
  if (!stories.length) return result; // the common case: no Firebase touched at all

  const { data } = await getDoc(DOC);
  if (data.enabled === false) return result;
  const subs = (data.subs ?? {}) as unknown as Record<string, Sub | null>;

  const gone: Change[] = [];
  let sends = 0;
  for (const sub of Object.values(subs)) {
    if (!sub || !sub.endpoint || !sub.rid || sends >= MAX_SENDS) continue;
    const mine = stories.filter((s) => ownerOf[s.pid] === String(sub.rid) && !(sub.muted && sub.muted[s.pid]));
    if (!mine.length) continue;
    result.devices += 1;
    // One story per player — the newest — then at most PER_DEVICE notifications.
    const seen = new Set<string>();
    const latest = mine.filter((s) => (seen.has(s.pid) ? false : (seen.add(s.pid), true)));
    const shown = latest.length > PER_DEVICE ? latest.slice(0, PER_DEVICE - 1) : latest;
    const payloads: Record<string, unknown>[] = shown.map((s) => ({
      title: clip(s.title || `${s.name} news`, 80),
      body: clip(s.description || s.title, 180),
      url: `${SITE}?player=${s.pid}&news=1`,
      icon: `${SITE}icon-192.png`,
      tag: `ffnews-${s.pid}`,
    }));
    if (latest.length > shown.length) {
      const rest = latest.slice(shown.length);
      /* One notification for the rest, but it carries each story too (up to MORE_ITEMS,
         kept short to fit a push), so the phone's alert log lists them one by one. */
      payloads.push({
        title: `News on ${rest.length} more of your players`,
        body: clip(rest.map((s) => s.title || s.name).filter(Boolean).join(' · '), 180),
        url: `${SITE}?news=team`,
        icon: `${SITE}icon-192.png`,
        tag: 'ffnews-more',
        items: rest.slice(0, MORE_ITEMS).map((s) => ({
          title: clip(s.title || `${s.name} news`, 80),
          body: clip(s.description || s.title, 120),
          url: `${SITE}?player=${s.pid}&news=1`,
          tag: `ffnews-${s.pid}`,
        })),
      });
    }
    for (const payload of payloads) {
      if (sends >= MAX_SENDS) break;
      sends += 1;
      const sent = await sendPush(sub, payload, keys);
      if (sent.ok) result.delivered += 1;
      else if (sent.gone) {
        result.gone += 1;
        gone.push([['subs', sub.deviceId], DELETE]);
        break;
      } else result.failed += 1;
    }
  }
  if (gone.length) await patchDoc(DOC, gone);
  return result;
}
