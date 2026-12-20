/**
 * Send a notification from a server, where push services will accept it.
 *
 * A browser cannot do this: Apple's push service refuses the browser's CORS
 * preflight, so a phone can subscribe but never send. This reads the stored
 * subscriptions and posts to them directly.
 *
 *   npm run push:send -- --to jaren-eells --title "..." --body "..." [--url contest/abc]
 */
import { initializeApp } from 'firebase/app';
import { deleteField, doc, getDoc, initializeFirestore, setDoc } from 'firebase/firestore';
import { sendPush, type PushSubscriptionRecord } from '../src/lib/push/webpush';

const app = initializeApp({
  apiKey: 'AIzaSyBQzn4hcka-PM4Ns7OO22p7OgvQ4iQ4do8', authDomain: 'stocks-b13c5.firebaseapp.com',
  projectId: 'stocks-b13c5', storageBucket: 'stocks-b13c5.firebasestorage.app',
  messagingSenderId: '1011539617993', appId: '1:1011539617993:web:b5e3dce1c1a43a7d634518',
});
const db = initializeFirestore(app, { ignoreUndefinedProperties: true });

const PUBLIC = 'BECeWIvWIQbyoo3WTaPFDrnHA1TnLc6wenFwiSdUNmbn5KvbLvMkTeLt0WuY6YGied1-zhvvrv35edrNgteIzY0';
const PRIVATE = process.env.VAPID_PRIVATE_KEY ?? 'enbbyx2gXbiveeK85R88qPlDC--fyKxgPZCpb6flKss';

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

void (async () => {
  const to = arg('to');
  if (!to) throw new Error('--to <personKey> is required');
  const base = 'https://jeells96.github.io/FantasyContests/';
  const payload = {
    title: arg('title') ?? 'Fantasy Contests',
    body: arg('body') ?? 'Test notification',
    url: `${base}${(arg('url') ?? '').replace(/^\//, '')}`,
    icon: `${base}icon-192.png`,
    tag: arg('tag') ?? `test-${Date.now()}`,
  };

  const snapshot = await getDoc(doc(db, 'config', 'push-subs'));
  const devices = ((snapshot.data()?.subs ?? {}) as Record<string, Record<string, PushSubscriptionRecord & { deviceId: string }>>)[to] ?? {};
  const records = Object.values(devices).filter(Boolean);
  console.log(`${records.length} device(s) for ${to}`);

  for (const record of records) {
    const result = await sendPush(record, payload, {
      publicKey: PUBLIC,
      privateKey: PRIVATE,
      subject: 'mailto:fantasycontests@users.noreply.github.com',
    });
    console.log(`  ${new URL(record.endpoint).host} -> ${result.status} ${result.ok ? 'delivered' : result.gone ? 'GONE (removing)' : 'failed'}`);
    if (result.gone) {
      await setDoc(doc(db, 'config', 'push-subs'), { subs: { [to]: { [record.deviceId]: deleteField() } } }, { merge: true });
    }
  }
  process.exit(0);
})();
