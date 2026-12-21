/**
 * The notification sender, as a Cloudflare Worker.
 *
 * The app cannot send a push itself — Apple's push service refuses a browser's
 * cross-origin request — so it leaves each message in config/push-outbox and
 * pings this worker, which sends it within a second or two. A once-a-minute
 * schedule drains the queue as well, so a ping that never arrives costs a
 * minute, not the message.
 *
 * It applies exactly the rules the old sender did, from the same modules:
 * who may notify whom (policy), what is recorded in each person's in-app
 * history (inboxPlan), and the Web Push encryption checked against an
 * independent implementation (webpush).
 */
import { sendPush, type PushSubscriptionRecord } from '../../src/lib/push/webpush';
import { recipientsFor } from '../../src/lib/push/policy';
import { inboxDocId, planInbox, type InboxItem } from '../../src/lib/push/inboxPlan';
import { DELETE, getDoc, listDocs, patchDoc, PreconditionFailed, queryRange, type Change } from './firestore';
import { fetchSpreads } from '../../src/lib/providers/odds';
import { runSyncRound } from '../../src/lib/engine/syncRound';
import { finishContest } from '../../src/lib/engine/finalize';
import { allGamesFinal, deriveStatus } from '../../src/lib/engine/contestState';
import { getContest } from '../../src/lib/db';
import { keysForUids, linesMessage, newlyLined } from '../../src/lib/push/lines';
import type { ContestGame } from '../../src/types';
import { REMIND_BEFORE_MS, reminderDue, reminderMessage, reminderTargets, type ReminderContest } from '../../src/lib/push/reminders';

interface Env {
  VAPID_PRIVATE_KEY: string;
}

const PUBLIC_KEY = 'BECeWIvWIQbyoo3WTaPFDrnHA1TnLc6wenFwiSdUNmbn5KvbLvMkTeLt0WuY6YGied1-zhvvrv35edrNgteIzY0';
const SUBJECT = 'mailto:fantasycontests@users.noreply.github.com';
const SITE = 'https://jeells96.github.io/FantasyContests/';
const ORIGIN = 'https://jeells96.github.io';
const STALE_MS = 2 * 24 * 60 * 60 * 1000;

interface OutboxItem {
  to: string[];
  kind?: 'invite' | 'admin' | 'test' | 'result' | 'payment' | 'reminder' | 'entry' | 'lines';
  from?: string;
  title: string;
  body: string;
  url?: string;
  tag?: string;
  createdAt: string;
}
type Sub = PushSubscriptionRecord & { deviceId: string };

/**
 * Take what is queued, so that no other run can take it too.
 *
 * The removal only succeeds if the queue is exactly as it was read; if anyone
 * changed it meanwhile — a new message, or another run claiming first — read
 * again and retry. Whatever a run claims, it alone sends.
 */
async function claim(): Promise<Record<string, OutboxItem>> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const { data, updateTime } = await getDoc('config/push-outbox');
    const pending = (data.pending ?? {}) as Record<string, OutboxItem | null>;
    const ids = Object.keys(pending).filter((id) => pending[id]);
    if (ids.length === 0 || !updateTime) return {};
    try {
      await patchDoc('config/push-outbox', ids.map((id) => [['pending', id], DELETE] as Change), updateTime);
      return Object.fromEntries(ids.map((id) => [id, pending[id] as OutboxItem]));
    } catch (error) {
      if (!(error instanceof PreconditionFailed)) throw error;
    }
  }
  return {};
}

async function flush(env: Env): Promise<Record<string, number>> {
  const claimed = await claim();
  const ids = Object.keys(claimed);
  const result = { claimed: ids.length, delivered: 0, failed: 0, gone: 0, requeued: 0, heldBack: 0 };
  if (ids.length === 0) return result;

  const [people, prefs, subsDoc] = await Promise.all([
    getDoc('config/people'),
    getDoc('config/notify-prefs'),
    getDoc('config/push-subs'),
  ]);
  const directory = (people.data.people ?? {}) as Record<string, { pools?: string[] }>;
  const preferences = (prefs.data.prefs ?? {}) as Record<string, { muted?: Record<string, boolean> }>;
  const subs = (subsDoc.data.subs ?? {}) as Record<string, Record<string, Sub | null>>;

  const history = new Map<string, InboxItem[]>();
  const gone: Change[] = [];
  const requeue: Change[] = [];

  for (const id of ids) {
    const item = claimed[id];
    if (!item || Date.now() - Date.parse(item.createdAt) > STALE_MS) continue;
    const kind = item.kind ?? (item.tag === 'test' ? 'test' : 'invite');
    // Test notifications are switched off for everyone. An older copy of the
    // app still open on someone's phone can queue one; it goes nowhere.
    if (kind === 'test') continue;
    const allowed = recipientsFor(kind, directory, preferences, item.from, item.to ?? []);
    result.heldBack += (item.to ?? []).length - allowed.length;

    for (const key of allowed) {
      history.set(key, [
        ...(history.get(key) ?? []),
        {
          id,
          title: item.title,
          body: item.body,
          ...(item.url ? { url: item.url } : {}),
          kind,
          ...(item.tag ? { tag: item.tag } : {}),
          at: item.createdAt,
        },
      ]);
    }

    const payload = {
      title: item.title,
      body: item.body,
      url: `${SITE}${(item.url ?? '').replace(/^\//, '')}`,
      icon: `${SITE}icon-192.png`,
      tag: item.tag,
    };
    let retry = false;
    const sends = allowed.flatMap((key) =>
      Object.values(subs[key] ?? {})
        .filter((record): record is Sub => Boolean(record))
        .map(async (record) => {
          const sent = await sendPush(record, payload, {
            publicKey: PUBLIC_KEY,
            privateKey: env.VAPID_PRIVATE_KEY,
            subject: SUBJECT,
          });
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
    await Promise.all(sends);
    // A blip at the push service puts it back for the next run.
    if (retry) {
      requeue.push([['pending', id], item]);
      result.requeued += 1;
    }
  }

  await Promise.all([
    ...[...history].map(async ([key, arriving]) => {
      const path = `config/${inboxDocId(key)}`;
      const existing = ((await getDoc(path)).data.items ?? {}) as Record<string, InboxItem>;
      const { set, remove } = planInbox(existing, arriving);
      await patchDoc(path, [
        ...Object.entries(set).map(([itemId, value]) => [['items', itemId], value] as Change),
        ...remove.map((itemId) => [['items', itemId], DELETE] as Change),
      ]);
    }),
    gone.length ? patchDoc('config/push-subs', gone) : Promise.resolve(),
    requeue.length ? patchDoc('config/push-outbox', requeue) : Promise.resolve(),
  ]);
  return result;
}

/**
 * Thirty minutes before a contest locks, remind whoever has not submitted.
 *
 * The contest is marked first, and only if nobody changed it since it was
 * read, so the reminder goes out once however many runs overlap. The message
 * goes through the normal queue, so it lands in history and is sent by the
 * flush that follows.
 */
async function remind(): Promise<number> {
  const now = Date.now();
  const due = (
    await queryRange('contests', 'lockTime', new Date(now).toISOString(), new Date(now + REMIND_BEFORE_MS).toISOString())
  ).filter((row) => reminderDue(row.data as unknown as ReminderContest, now));
  if (due.length === 0) return 0;

  const people = ((await getDoc('config/people')).data.people ?? {}) as Record<string, { uid?: string; deviceIds?: string[] }>;
  let queued = 0;
  for (const row of due) {
    const contest = { ...(row.data as unknown as ReminderContest), id: row.id };
    try {
      await patchDoc(`contests/${row.id}`, [[['reminderSentAt'], new Date(now).toISOString()]], row.updateTime);
    } catch (error) {
      if (error instanceof PreconditionFailed) continue; // changed meanwhile: next minute
      throw error;
    }
    const standings = await listDocs(`contests/${row.id}/standings`);
    const submitted = new Set(standings.filter((s) => s.data.submitted === true).map((s) => s.id));
    const to = reminderTargets(contest, people, submitted);
    if (to.length === 0) continue;
    const { title, body } = reminderMessage(contest, now);
    const item: OutboxItem = {
      to,
      kind: 'reminder',
      title,
      body,
      url: `contest/${row.id}`,
      tag: `remind-${row.id}`,
      createdAt: new Date(now).toISOString(),
    };
    await patchDoc('config/push-outbox', [[['pending', `remind-${row.id}`], item]]);
    queued += 1;
  }
  return queued;
}

/** How often the worker looks for a line that has not posted, per contest. */
const LINES_EVERY_MS = 30 * 60 * 1000;

/**
 * Lines that post after a contest was made: store them and tell entrants.
 *
 * The app does this too while someone has the contest open; this covers the
 * hours when nobody does. The games are written only if the contest is
 * unchanged since it was read, so a line the app stored meanwhile is not
 * stored or announced a second time.
 */
async function pullLines(): Promise<number> {
  const now = Date.now();
  const rows = await queryRange(
    'contests',
    'lastGameStart',
    new Date(now).toISOString(),
    new Date(now + 21 * 86_400_000).toISOString(),
  );
  let announced = 0;
  for (const row of rows) {
    const data = row.data as Record<string, unknown>;
    if (data.finalizedAt || !(data.gameWinner as { enabled?: boolean } | undefined)?.enabled) continue;
    const last = Date.parse(String(data.lastSpreadCheckAt ?? ''));
    if (Number.isFinite(last) && now - last < LINES_EVERY_MS) continue;
    const games = (data.games ?? []) as unknown as ContestGame[];
    const pending = games.filter(
      (game) => !(game.spread && Number.isFinite(game.spread.homeSpread)) && game.state === 'pre' && Date.parse(game.startTime) > now,
    );
    if (pending.length === 0) continue;

    const spreads = await fetchSpreads(pending).catch(() => new Map());
    const next = games.map((game) => (spreads.has(game.id) && !game.spread ? { ...game, spread: spreads.get(game.id) } : game));
    const added = newlyLined(games, next);
    const stamp: Change = [['lastSpreadCheckAt'], new Date(now).toISOString()];
    if (added.length === 0) {
      await patchDoc(`contests/${row.id}`, [stamp]);
      continue;
    }
    try {
      await patchDoc(`contests/${row.id}`, [[['games'], next], stamp], row.updateTime);
    } catch (error) {
      if (error instanceof PreconditionFailed) continue; // changed meanwhile: look again next time
      throw error;
    }
    const [standings, people] = await Promise.all([listDocs(`contests/${row.id}/standings`), getDoc('config/people')]);
    const entered = new Set(standings.filter((s) => s.data.submitted === true).map((s) => s.id));
    const to = keysForUids((people.data.people ?? {}) as Record<string, { uid?: string; deviceIds?: string[] }>, entered);
    if (to.length === 0) continue;
    const item: OutboxItem = {
      to,
      kind: 'lines',
      ...linesMessage(String(data.name ?? 'Your contest'), added),
      url: `contest/${row.id}?go=picks`,
      tag: `lines-${row.id}`,
      createdAt: new Date(now).toISOString(),
    };
    await patchDoc('config/push-outbox', [[['pending', `lines-${row.id}-${now}`], item]]);
    announced += 1;
  }
  return announced;
}

/**
 * Keep live contests scoring, and finish them, with nobody's app open.
 *
 * The app runs a round every 25 seconds while someone has a contest up; this
 * runs the same round once a minute regardless, so scores keep moving and the
 * result — with its winner and money notifications — goes out when the last
 * game ends, not when someone next opens the app. Rounds are claimed on the
 * contest itself, so the worker and any open app never both do one.
 */
async function scoreLive(): Promise<{ scored: number; finished: number }> {
  const now = Date.now();
  const rows = await queryRange(
    'contests',
    'lastGameStart',
    new Date(now - 18 * 3_600_000).toISOString(),
    new Date(now + 21 * 86_400_000).toISOString(),
  );
  let scored = 0;
  let finished = 0;
  for (const row of rows) {
    const data = row.data as Record<string, unknown>;
    if (data.finalizedAt || data.announcedAt) continue;
    if (Date.parse(String(data.lockTime ?? '')) > now) continue; // not started
    try {
      if (await runSyncRound(row.id)) scored += 1;
      // Games all final but no result recorded (a round that died midway):
      // finish it now rather than wait for someone to open it.
      const fresh = await getContest(row.id);
      if (fresh && !fresh.announcedAt && !fresh.finalizedAt && allGamesFinal(fresh) && deriveStatus(fresh) === 'complete') {
        if (await finishContest(fresh)) finished += 1;
      }
    } catch {
      // One contest's trouble never stops the others.
    }
  }
  return { scored, finished };
}

const cors = {
  'Access-Control-Allow-Origin': ORIGIN,
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    // The ping carries nothing: it only says "look at the queue now", so
    // anyone sending one can do no more than make a send happen sooner.
    if (url.pathname === '/flush' && request.method === 'POST') {
      try {
        return Response.json(await flush(env), { headers: cors });
      } catch (error) {
        return Response.json({ error: String(error) }, { status: 500, headers: cors });
      }
    }
    return new Response('ok', { headers: cors });
  },

  async scheduled(_event: unknown, env: Env, ctx: { waitUntil: (p: Promise<unknown>) => void }): Promise<void> {
    // Reminders first, so the flush right after sends them.
    ctx.waitUntil(
      remind()
        .catch(() => 0)
        .then(() => pullLines().catch(() => 0))
        .then(() => scoreLive().catch(() => null))
        .then(() => flush(env)),
    );
  },
};
