/**
 * Notifications for Jaren's Bets, sent by the same worker as Fantasy Contests.
 *
 * Jaren's Bets lives in its own Firebase project (mlb-bets-d196c), whose rules
 * only accept writes to existing collections, so everything here sits in
 * `app_settings`:
 *
 *   app_settings/push_outbox   pending.{id} = OutboxItem      (queued messages)
 *   app_settings/push_subs     subs.{member}.{device} = Sub   (who can be reached)
 *   app_settings/notify_prefs  prefs.{member} = Prefs         (what each person wants)
 *   app_settings/board_access  members = JSON list            (what each person may open)
 *
 * The one VAPID pair is shared with Fantasy Contests: a push subscription is
 * bound to the sender's public key, not to the site, so one key serves both.
 */
import { sendPush, type PushSubscriptionRecord } from '../../../src/lib/push/webpush';
import { DELETE, getDoc, patchDoc, PreconditionFailed, project, type Change } from '../firestore';

export const JB = project('mlb-bets-d196c', 'AIzaSyAm8TgK3Hl5ndWmqpYlBJs-u64JbeIg2W0');
export const JB_SITE = 'https://jeells96.github.io/Jarens-Bets/';
const OUTBOX = 'app_settings/push_outbox';
const SUBS = 'app_settings/push_subs';
const PREFS = 'app_settings/notify_prefs';
const ACCESS = 'app_settings/board_access';
const STALE_MS = 2 * 24 * 60 * 60 * 1000;
/** Sends per run. The free plan allows 50 outside calls and little CPU a run; the rest wait a minute. */
const MAX_SENDS = 25;

/** The owner. Only this account is ever told about sign-ups. */
export const OWNER_KEY = 'jaren_eells';
/** Signing in with the owner PIN files the device as "admin": that is the owner too. */
export const OWNER_KEYS = [OWNER_KEY, 'admin'];

export type Kind = 'superlocks' | 'lines' | 'results' | 'signups' | 'scratches' | 'test';
/** Apps a member can hold; 'superlocks' is the Super Locks view. */
export type AppKey = 'mlb' | 'mlbfree' | 'nfl' | 'nba' | 'hockey' | 'nascar' | 'superlocks';

export interface OutboxItem {
  kind: Kind;
  /** The app the message is about, when it is about one. */
  app?: AppKey;
  title: string;
  body: string;
  /** Path inside the site, e.g. "index.html#superlocks". */
  url?: string;
  /** Where it lands instead for someone who holds Super Locks (e.g. that day's Super Locks results). */
  urlSuper?: string;
  tag?: string;
  createdAt: string;
  /** Only these members (keys), e.g. a test sent to oneself. */
  to?: string[];
}
export interface Prefs {
  superlocks?: boolean;
  lines?: boolean;
  results?: boolean;
  signups?: boolean;
  scratches?: boolean;
  /** Apps whose lines and results this person wants. Absent: every app they hold. */
  apps?: Record<string, boolean>;
}
type Sub = PushSubscriptionRecord & { deviceId: string };
interface Member {
  name?: string | null;
  apps?: string[] | null;
  active?: boolean;
  paidUntil?: string;
  /** Notifications are a plan feature: on unless the owner switched them off (false). */
  notify?: boolean;
}

/** The key a member is filed under: their name, lower-case, punctuation folded. */
export function memberKey(name: string): string {
  return String(name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function todayPT(now: number): string {
  return new Date(now).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}

/**
 * Which apps a person may open. A name with no member record is on the free
 * trial, which unlocks everything; a switched-off or expired member gets nothing.
 */
export function grantsFor(key: string, members: Member[], now: number): Set<string> | 'all' | null {
  const m = members.find((x) => x && x.name != null && memberKey(String(x.name)) === key);
  if (!m) return 'all';
  if (m.active === false) return null;
  if (m.paidUntil && String(m.paidUntil) < todayPT(now)) return null;
  return Array.isArray(m.apps) ? new Set(m.apps) : 'all';
}

/** Switched off for this member on The Board's member list. The owner is never switched off. */
export function notifyOff(key: string, members: Member[]): boolean {
  if (OWNER_KEYS.includes(key)) return false;
  const m = members.find((x) => x && x.name != null && memberKey(String(x.name)) === key);
  return !!m && m.notify === false;
}

/** May this person be told this, given what they hold and what they asked for? */
export function wants(key: string, item: OutboxItem, prefs: Prefs | undefined, grants: Set<string> | 'all' | null): boolean {
  if (item.to && !item.to.includes(key)) return false;
  if (item.kind === 'test') return !!item.to; // only ever to whoever asked
  // Owner-only alerts: on unless the owner switched them off.
  if (item.kind === 'signups' || item.kind === 'scratches') return OWNER_KEYS.includes(key) && prefs?.[item.kind] !== false;
  if (!prefs || prefs[item.kind] !== true) return false; // nobody is opted in to anything by default
  if (grants === null) return false;
  const app = item.kind === 'superlocks' ? 'superlocks' : item.app;
  if (!app) return true;
  if (grants !== 'all' && !grants.has(app)) return false;
  if (item.kind !== 'superlocks' && prefs.apps && prefs.apps[app] === false) return false;
  return true;
}

/** Take what is queued so no other run can take it too (same rule as Fantasy Contests). */
async function claim(): Promise<Record<string, OutboxItem>> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const { data, updateTime } = await getDoc(OUTBOX, JB);
    const pending = (data.pending ?? {}) as unknown as Record<string, OutboxItem | null>;
    const ids = Object.keys(pending).filter((id) => pending[id]);
    if (ids.length === 0 || !updateTime) return {};
    try {
      await patchDoc(OUTBOX, ids.map((id) => [['pending', id], DELETE] as Change), updateTime, JB);
      return Object.fromEntries(ids.map((id) => [id, pending[id] as OutboxItem]));
    } catch (error) {
      if (!(error instanceof PreconditionFailed)) throw error;
    }
  }
  return {};
}

export interface Keys {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export async function flushJB(keys: Keys, now = Date.now()): Promise<Record<string, number>> {
  const result = { claimed: 0, delivered: 0, failed: 0, gone: 0, requeued: 0, skipped: 0 };
  const claimed = await claim();
  const ids = Object.keys(claimed);
  result.claimed = ids.length;
  if (ids.length === 0) return result;

  const [subsDoc, prefsDoc, accessDoc] = await Promise.all([getDoc(SUBS, JB), getDoc(PREFS, JB), getDoc(ACCESS, JB)]);
  const subs = (subsDoc.data.subs ?? {}) as unknown as Record<string, Record<string, Sub | null>>;
  const prefs = (prefsDoc.data.prefs ?? {}) as unknown as Record<string, Prefs>;
  let members: Member[] = [];
  try {
    members = JSON.parse(String(accessDoc.data.members ?? '[]')) as Member[];
  } catch {
    members = [];
  }

  const gone: Change[] = [];
  const requeue: Change[] = [];
  let sends = 0;
  for (const id of ids) {
    const item = claimed[id];
    if (!item || now - Date.parse(item.createdAt) > STALE_MS) continue;
    const targets = Object.keys(subs).filter((key) => !notifyOff(key, members) && wants(key, item, prefs[key], grantsFor(key, members, now)));
    const records = targets.flatMap((key) =>
      Object.values(subs[key] ?? {})
        .filter((r): r is Sub => Boolean(r && r.endpoint))
        .map((r) => [key, r] as const),
    );
    const holdsSuper = (key: string) => {
      const g = grantsFor(key, members, now);
      return g === 'all' || (g instanceof Set && g.has('superlocks'));
    };
    if (sends + records.length > MAX_SENDS) {
      // Out of calls for this run: the whole message waits for the next one.
      requeue.push([['pending', id], item]);
      result.requeued += 1;
      continue;
    }
    sends += records.length;
    const payloadFor = (key: string) => ({
      title: item.title,
      body: item.body,
      url: `${JB_SITE}${((item.urlSuper && holdsSuper(key) ? item.urlSuper : item.url) ?? 'index.html').replace(/^\//, '')}`,
      icon: `${JB_SITE}icon-512.png`,
      tag: item.tag ?? item.kind,
    });
    let retry = false;
    await Promise.all(
      records.map(async ([key, record]) => {
        const sent = await sendPush(record, payloadFor(key), keys);
        if (sent.ok) result.delivered += 1;
        else if (sent.gone) {
          result.gone += 1;
          gone.push([['subs', key, record.deviceId], DELETE]);
        } else {
          result.failed += 1;
          if (sent.status === 0 || sent.status >= 500 || sent.status === 429) retry = true;
        }
      }),
    );
    if (!records.length) result.skipped += 1;
    if (retry) {
      requeue.push([['pending', id], item]);
      result.requeued += 1;
    }
  }
  await Promise.all([
    gone.length ? patchDoc(SUBS, gone, undefined, JB) : Promise.resolve(),
    requeue.length ? patchDoc(OUTBOX, requeue, undefined, JB) : Promise.resolve(),
  ]);
  return result;
}

/** Queue a message for the next flush. */
export async function enqueueJB(id: string, item: OutboxItem): Promise<void> {
  await patchDoc(OUTBOX, [[['pending', id], item]], undefined, JB);
}

/* ------------------------------------------------------- the alert's page -- */

/**
 * Every alert keeps its full content in app_settings/notify_log, and its
 * notification opens index.html#alert/<id>, where The Board shows exactly those
 * bets, grouped. The notification itself only has to say how many of each.
 */
const LOG = 'app_settings/notify_log';
const LOG_DAYS = 4;
export interface AlertGroup {
  /** "2 moneyline values" */
  label: string;
  /** App the group belongs to: its "Open in…" button. */
  app?: string;
  rows: string[];
}
export interface AlertEntry {
  kind: Kind;
  app?: string;
  title: string;
  /** One line under the title on the alert's page. */
  sub?: string;
  groups: AlertGroup[];
}
export const alertUrl = (id: string) => `index.html#alert/${encodeURIComponent(id)}`;
export async function logAlert(id: string, entry: AlertEntry, now = Date.now()): Promise<void> {
  const doc = (await getDoc(LOG, JB)).data as { items?: Record<string, string> };
  const changes: Change[] = [[['items', id], JSON.stringify({ ...entry, t: now })]];
  for (const [k, v] of Object.entries(doc.items ?? {})) {
    let t = 0;
    try { t = Number(JSON.parse(v).t) || 0; } catch { /* unreadable: drop it */ }
    if (now - t > LOG_DAYS * 86400000) changes.push([['items', k], DELETE]);
  }
  await patchDoc(LOG, changes, undefined, JB);
}
/** "• 3 spreads" lines for the notification body. */
export function groupSummary(groups: AlertGroup[], max = 6): string {
  const lines = groups.slice(0, max).map((g) => `• ${g.label}`);
  if (groups.length > max) lines.push(`+${groups.length - max} more`);
  return lines.join('\n');
}
