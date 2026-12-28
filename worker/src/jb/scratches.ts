/**
 * Late scratches, for the owner only.
 *
 * Every ten minutes: today's published picks for The Key, Icing and Gridline,
 * against ESPN's injury report. A player in a pick who is now listed OUT is
 * flagged once, naming the picks that ride on him and ESPN's own note. Nothing
 * is changed in the picks or their grading; this only tells Jaren.
 */
import { getDoc, patchDoc, project } from '../firestore';
import { JB, enqueueJB } from './push';

const NFLP = project('nflbets-45561', 'AIzaSyAznP57admgAtnJqnMu7uJ6WZYpYjrIP3g');
const STATE = 'app_settings/scratch_state';

interface Lock { cat: string; gm?: string; desc?: string }
interface Injury { status?: string; shortComment?: string; athlete?: { displayName?: string } }
interface TeamInjuries { displayName?: string; injuries?: Injury[] }

const SPORTS = [
  { app: 'nba', name: 'The Key', espn: 'basketball/nba', doc: 'nba/today', maxAgeDays: 0 },
  { app: 'hockey', name: 'Icing', espn: 'hockey/nhl', doc: 'nhl/today', maxAgeDays: 0 },
  { app: 'nfl', name: 'Gridline', espn: 'football/nfl', doc: 'gridline/todayLocks', maxAgeDays: 6 },
] as const;

function ptDay(ms: number): string {
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}

/** Today's picks, in either of the two shapes the apps store them. */
async function picks(path: string, today: string, maxAgeDays: number): Promise<Lock[]> {
  const d = (await getDoc(path, NFLP)).data as Record<string, unknown>;
  let doc: { date?: string; locks?: unknown } = {};
  if (typeof d.data === 'string') doc = JSON.parse(d.data);
  else doc = { date: d.date as string, locks: typeof d.locks === 'string' ? JSON.parse(d.locks) : d.locks };
  if (!doc.date || !Array.isArray(doc.locks)) return [];
  const age = (Date.parse(today + 'T12:00:00Z') - Date.parse(String(doc.date) + 'T12:00:00Z')) / 86400000;
  return age >= 0 && age <= maxAgeDays ? (doc.locks as Lock[]) : [];
}

/** A pick mentions the player by full name, as a whole word run. */
export function mentions(desc: string, name: string): boolean {
  if (!name || name.length < 4) return false;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z])${esc}([^A-Za-z]|$)`).test(desc);
}

export async function scratchTick(now = Date.now()): Promise<string> {
  const today = ptDay(now);
  const state = (await getDoc(STATE, JB)).data as Record<string, unknown>;
  const seen: Record<string, string> = {};
  for (const [k, v] of Object.entries((state.seen ?? {}) as Record<string, string>)) if (String(v) >= ptDay(now - 3 * 86400000)) seen[k] = String(v);
  const notes: string[] = [];
  for (const s of SPORTS) {
    try {
      const locks = await picks(s.doc, today, s.maxAgeDays);
      if (!locks.length) continue;
      const r = await fetch(`https://site.api.espn.com/apis/site/v2/sports/${s.espn}/injuries`);
      if (!r.ok) throw new Error(`ESPN ${r.status}`);
      const teams = ((await r.json()) as { injuries?: TeamInjuries[] }).injuries ?? [];
      for (const t of teams) {
        for (const inj of t.injuries ?? []) {
          const who = inj.athlete?.displayName ?? '';
          if (String(inj.status).toLowerCase() !== 'out') continue;
          const hit = locks.filter((l) => mentions(String(l.desc ?? ''), who));
          if (!hit.length) continue;
          const key = `${s.app}|${who}|${today}`.replace(/[^A-Za-z0-9|_-]+/g, '_');
          if (seen[key]) continue;
          seen[key] = today;
          const list = hit.slice(0, 4).map((l) => `• ${String(l.desc ?? '').trim()}${l.gm ? ` (${l.gm})` : ''}`);
          if (hit.length > 4) list.push(`+${hit.length - 4} more`);
          await enqueueJB(`scratch-${key}-${now}`, {
            kind: 'scratches',
            app: s.app,
            title: `⚠️ ${who} is OUT · ${s.name}`,
            body: [`${hit.length} of today's picks ride on him:`, ...list, inj.shortComment ? `ESPN: ${inj.shortComment}` : ''].filter(Boolean).join('\n'),
            url: `index.html#${s.app}`,
            tag: `scratch-${s.app}`,
            createdAt: new Date(now).toISOString(),
          });
          notes.push(`${s.app}: ${who}`);
        }
      }
    } catch (e) {
      notes.push(`${s.app}: ${(e as Error).message}`);
    }
  }
  await patchDoc(STATE, [[['seen'], seen], [['t'], now], [['last'], notes.join('; ') || 'nothing new']], undefined, JB);
  return notes.join('; ') || 'nothing new';
}
