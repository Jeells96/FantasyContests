/**
 * Deliver whatever the app has queued.
 *
 * Runs on a GitHub schedule (see .github/workflows/push-outbox.yml). The app
 * cannot send pushes itself — Apple's push service rejects a browser's
 * cross-origin request — so it leaves messages in `config/push-outbox`, and
 * this signs and posts them from a server, where they are accepted.
 *
 * Only what was actually handled is removed, key by key, so a message queued
 * while this run was working is left for the next one. Endpoints a push service
 * reports as gone are dropped from the subscription list as it goes.
 *
 *   npm run push:outbox            deliver and clear
 *   npm run push:outbox -- --dry   show what would be sent
 */
import { initializeApp } from 'firebase/app';
import { deleteField, doc, getDoc, initializeFirestore, setDoc } from 'firebase/firestore';
import { sendPush, type PushSubscriptionRecord } from '../src/lib/push/webpush';
import { recipientsFor } from '../src/lib/push/policy';
import { inboxDocId, planInbox, type InboxItem } from '../src/lib/push/inboxPlan';

const app = initializeApp({
  apiKey: 'AIzaSyBQzn4hcka-PM4Ns7OO22p7OgvQ4iQ4do8', authDomain: 'stocks-b13c5.firebaseapp.com',
  projectId: 'stocks-b13c5', storageBucket: 'stocks-b13c5.firebasestorage.app',
  messagingSenderId: '1011539617993', appId: '1:1011539617993:web:b5e3dce1c1a43a7d634518',
});
const db = initializeFirestore(app, { ignoreUndefinedProperties: true });

const PUBLIC = 'BECeWIvWIQbyoo3WTaPFDrnHA1TnLc6wenFwiSdUNmbn5KvbLvMkTeLt0WuY6YGied1-zhvvrv35edrNgteIzY0';
const PRIVATE = process.env.VAPID_PRIVATE_KEY || 'enbbyx2gXbiveeK85R88qPlDC--fyKxgPZCpb6flKss';
const SUBJECT = 'mailto:fantasycontests@users.noreply.github.com';
const SITE = 'https://jeells96.github.io/FantasyContests/';

/** A message this old is about a contest that has moved on; drop it unsent. */
const STALE_MS = 2 * 24 * 60 * 60 * 1000;

interface OutboxItem {
  to: string[];
  /** Older items predate kinds; they were all invites or tests. */
  kind?: 'invite' | 'admin' | 'test';
  from?: string;
  title: string;
  body: string;
  url?: string;
  tag?: string;
  createdAt: string;
}
type Subscriptions = Record<string, Record<string, (PushSubscriptionRecord & { deviceId: string }) | null>>;

const dry = process.argv.includes('--dry');

void (async () => {
  const [outbox, subsDoc, peopleDoc, prefsDoc] = await Promise.all([
    getDoc(doc(db, 'config', 'push-outbox')),
    getDoc(doc(db, 'config', 'push-subs')),
    getDoc(doc(db, 'config', 'people')),
    getDoc(doc(db, 'config', 'notify-prefs')),
  ]);
  const people = (peopleDoc.data()?.people ?? {}) as Record<string, { pools?: string[] } | null>;
  const prefs = (prefsDoc.data()?.prefs ?? {}) as Record<string, { muted?: Record<string, boolean> } | null>;

  const pending = ((outbox.data()?.pending ?? {}) as Record<string, OutboxItem | null>);
  const subs = (subsDoc.data()?.subs ?? {}) as Subscriptions;
  const ids = Object.keys(pending).filter((id) => pending[id]);
  console.log(`${ids.length} queued`);
  if (ids.length === 0) process.exit(0);

  const handled: string[] = [];
  /** personKey -> what to add to their in-app history. */
  const history = new Map<string, InboxItem[]>();
  const gone: { key: string; deviceId: string }[] = [];
  let delivered = 0;
  let failed = 0;

  for (const id of ids) {
    const item = pending[id] as OutboxItem;
    const age = Date.now() - Date.parse(item.createdAt);
    if (!Number.isFinite(age) || age > STALE_MS) {
      console.log(`  ${id}: stale, dropped`);
      handled.push(id);
      continue;
    }
    const payload = {
      title: item.title,
      body: item.body,
      url: `${SITE}${(item.url ?? '').replace(/^\//, '')}`,
      icon: `${SITE}icon-192.png`,
      tag: item.tag,
    };
    const kind = item.kind ?? (item.tag === 'test' ? 'test' : 'invite');
    const allowed = recipientsFor(kind, people, prefs, item.from, item.to ?? []);
    // Recorded for everyone it is meant for, phone subscribed or not, so the
    // app can always show what a badge was about.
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
    const skipped = (item.to ?? []).length - allowed.length;
    const targets = allowed.flatMap((key) =>
      Object.values(subs[key] ?? {})
        .filter((record): record is PushSubscriptionRecord & { deviceId: string } => Boolean(record))
        .map((record) => ({ key, record })),
    );
    console.log(
      `  ${id}: [${kind}] "${item.title}" -> ${allowed.join(', ') || 'nobody'} (${targets.length} device(s))` +
        (skipped > 0 ? `, ${skipped} held back (no shared group, or switched off)` : ''),
    );
    if (dry) continue;

    // A transient failure keeps the message for the next run; anything else
    // — delivered, gone, or nobody subscribed — is finished with.
    let retry = false;
    for (const { key, record } of targets) {
      const result = await sendPush(record, payload, { publicKey: PUBLIC, privateKey: PRIVATE, subject: SUBJECT });
      if (result.ok) delivered += 1;
      else if (result.gone) gone.push({ key, deviceId: record.deviceId });
      else {
        failed += 1;
        // Server-side trouble or a network blip is worth another go; a 4xx
        // that is not "gone" means the request itself is wrong and will not
        // improve by repeating it.
        if (result.status === 0 || result.status >= 500 || result.status === 429) retry = true;
        console.log(`    ${new URL(record.endpoint).host}: ${result.status}`);
      }
    }
    if (!retry) handled.push(id);
  }

  if (!dry) {
    for (const [key, arriving] of history) {
      const ref = doc(db, 'config', inboxDocId(key));
      const existing = ((await getDoc(ref)).data()?.items ?? {}) as Record<string, InboxItem | null>;
      const { set, remove } = planInbox(existing, arriving);
      await setDoc(
        ref,
        { items: { ...set, ...Object.fromEntries(remove.map((id) => [id, deleteField()])) } },
        { merge: true },
      );
    }
  }

  if (!dry && handled.length > 0) {
    await setDoc(
      doc(db, 'config', 'push-outbox'),
      { pending: Object.fromEntries(handled.map((id) => [id, deleteField()])) },
      { merge: true },
    );
  }
  if (!dry && gone.length > 0) {
    const patch: Record<string, Record<string, unknown>> = {};
    for (const entry of gone) patch[entry.key] = { ...(patch[entry.key] ?? {}), [entry.deviceId]: deleteField() };
    await setDoc(doc(db, 'config', 'push-subs'), { subs: patch }, { merge: true });
  }
  console.log(`delivered ${delivered}, failed ${failed}, gone ${gone.length}, cleared ${handled.length}/${ids.length}`);
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
