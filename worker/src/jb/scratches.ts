/**
 * Late scratches, for the owner only, and only on bets the owner is actually
 * making: the ones ticked in My Bets (The Board copies that slip to
 * app_settings/my_bets). Every ten minutes, a player in one of those bets who
 * ESPN now lists OUT is flagged once, with the bets that ride on him and ESPN's
 * note. Picks and grading are not touched.
 */
import { getDoc, patchDoc } from '../firestore';
import { JB, alertUrl, enqueueJB, logAlert, type AppKey } from './push';

const STATE = 'app_settings/scratch_state';
const SLIP = 'app_settings/my_bets';

interface Bet { app: AppKey; desc: string; d?: string }
interface Injury { status?: string; shortComment?: string; athlete?: { displayName?: string } }
interface TeamInjuries { displayName?: string; injuries?: Injury[] }

const SPORTS: Partial<Record<AppKey, { name: string; espn: string }>> = {
  nba: { name: 'The Key', espn: 'basketball/nba' },
  hockey: { name: 'Icing', espn: 'hockey/nhl' },
  nfl: { name: 'Gridline', espn: 'football/nfl' },
  mlb: { name: 'Diamond IQ', espn: 'baseball/mlb' },
};

function ptDay(ms: number): string {
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}

/** A bet mentions the player by full name, as a whole word run. */
export function mentions(desc: string, name: string): boolean {
  if (!name || name.length < 4) return false;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z])${esc}([^A-Za-z]|$)`).test(desc);
}

/** The owner's open bets, as The Board last copied them (ignored if a week stale). */
async function mySlip(now: number): Promise<Bet[]> {
  const d = (await getDoc(SLIP, JB)).data as { owner?: string };
  try {
    const s = JSON.parse(d.owner || '{}') as { at?: number; bets?: Bet[] };
    if (!s.at || now - s.at > 7 * 86400000) return [];
    return (s.bets ?? []).filter((b) => b && SPORTS[b.app] && b.desc);
  } catch {
    return [];
  }
}

export async function scratchTick(now = Date.now()): Promise<string> {
  const bets = await mySlip(now);
  if (!bets.length) return 'no open bets in My Bets';
  const today = ptDay(now);
  const state = (await getDoc(STATE, JB)).data as Record<string, unknown>;
  const seen: Record<string, string> = {};
  for (const [k, v] of Object.entries((state.seen ?? {}) as Record<string, string>)) if (String(v) >= ptDay(now - 3 * 86400000)) seen[k] = String(v);
  const notes: string[] = [];
  for (const app of [...new Set(bets.map((b) => b.app))]) {
    const s = SPORTS[app]!;
    const mine = bets.filter((b) => b.app === app);
    try {
      const r = await fetch(`https://site.api.espn.com/apis/site/v2/sports/${s.espn}/injuries`);
      if (!r.ok) throw new Error(`ESPN ${r.status}`);
      const teams = ((await r.json()) as { injuries?: TeamInjuries[] }).injuries ?? [];
      for (const t of teams) {
        for (const inj of t.injuries ?? []) {
          const who = inj.athlete?.displayName ?? '';
          if (String(inj.status).toLowerCase() !== 'out') continue;
          const hit = mine.filter((b) => mentions(b.desc, who));
          if (!hit.length) continue;
          const key = `${app}|${who}|${today}`.replace(/[^A-Za-z0-9|_-]+/g, '_');
          if (seen[key]) continue;
          seen[key] = today;
          const id = `scratch-${key}-${now}`;
          const title = `\u26a0\ufe0f ${who} is OUT \u00b7 ${s.name}`;
          const label = hit.length === 1 ? '1 of your bets rides on him' : `${hit.length} of your bets ride on him`;
          await logAlert(id, {
            kind: 'scratches', app, title,
            sub: `${t.displayName ? t.displayName + ' \u00b7 ' : ''}ESPN lists him out.`,
            groups: [
              { label, app, rows: hit.map((b) => b.desc) },
              ...(inj.shortComment ? [{ label: 'ESPN\u2019s note', rows: [inj.shortComment] }] : []),
            ],
          }, now);
          await enqueueJB(id, {
            kind: 'scratches', app, title,
            body: [label + ':', ...hit.slice(0, 3).map((b) => `\u2022 ${b.desc}`), hit.length > 3 ? `+${hit.length - 3} more` : ''].filter(Boolean).join('\n'),
            url: alertUrl(id),
            tag: `scratch-${app}`,
            createdAt: new Date(now).toISOString(),
          });
          notes.push(`${app}: ${who}`);
        }
      }
    } catch (e) {
      notes.push(`${app}: ${(e as Error).message}`);
    }
  }
  const last = notes.join('; ') || `checked ${bets.length} open bet(s): nobody out`;
  await patchDoc(STATE, [[['seen'], seen], [['t'], now], [['last'], last]], undefined, JB);
  return last;
}
