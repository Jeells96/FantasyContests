import { deleteField, doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { sendPush, fromBase64Url, type PushSubscriptionRecord } from './webpush';

/**
 * Opting in to being told about an invitation.
 *
 * Push costs nothing to send, which is the whole reason it is the mechanism
 * here: a text message has a per-message price and the free carrier gateways
 * that used to stand in for one are being switched off.
 *
 * The signing key below is in the client on purpose. Keeping it secret would
 * mean running a server, and the only thing it permits is sending a
 * notification to somebody who has already opted in to this site — it unlocks
 * no data. Replacing the pair invalidates every previous sender.
 */

/** Generated for this site. The private half is only ever used to sign a send. */
export const VAPID_PUBLIC_KEY = 'BECeWIvWIQbyoo3WTaPFDrnHA1TnLc6wenFwiSdUNmbn5KvbLvMkTeLt0WuY6YGied1-zhvvrv35edrNgteIzY0';
const VAPID_PRIVATE_KEY = 'enbbyx2gXbiveeK85R88qPlDC--fyKxgPZCpb6flKss';
/** Push services want a way to contact the sender; the site itself will do. */
const VAPID_SUBJECT = 'https://jeells96.github.io/FantasyContests/';

const CONFIG = 'config';
const SUBS_DOC = 'push-subs';

/** One device somebody has opted in on. */
export interface StoredSubscription extends PushSubscriptionRecord {
  /** Which device this is, so one person can be reached on several. */
  deviceId: string;
  label?: string;
  savedAt: string;
}

type SubsByPerson = Record<string, Record<string, StoredSubscription>>;

/* --------------------------------------------------------------- support -- */

export type PushSupport =
  | { state: 'ready' }
  /** iOS only delivers push to a site that has been added to the Home Screen. */
  | { state: 'needs-install'; reason: string }
  | { state: 'unsupported'; reason: string }
  | { state: 'denied'; reason: string };

function isStandalone(): boolean {
  const iosStandalone = (navigator as unknown as { standalone?: boolean }).standalone === true;
  return iosStandalone || window.matchMedia('(display-mode: standalone)').matches;
}

function isApple(): boolean {
  // iPadOS reports itself as a Mac, so a touch screen is what tells them apart.
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

/**
 * Whether this device can be notified, and what is in the way if not.
 *
 * The answer people most need is the iPhone one: the site has to be on the
 * Home Screen first. That is Apple's rule, not a choice made here, and saying
 * so plainly is more use than a disabled switch.
 */
export function pushSupport(): PushSupport {
  if (typeof window === 'undefined') return { state: 'unsupported', reason: 'Not a browser.' };
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    if (isApple() && !isStandalone()) {
      return {
        state: 'needs-install',
        reason: 'On iPhone, add this to your Home Screen first — tap Share, then “Add to Home Screen”, and open it from there.',
      };
    }
    return { state: 'unsupported', reason: 'This browser cannot show notifications.' };
  }
  if (isApple() && !isStandalone()) {
    return {
      state: 'needs-install',
      reason: 'On iPhone, add this to your Home Screen first — tap Share, then “Add to Home Screen”, and open it from there.',
    };
  }
  if (Notification.permission === 'denied') {
    return {
      state: 'denied',
      reason: 'Notifications are blocked for this site. Turn them back on in your device settings.',
    };
  }
  return { state: 'ready' };
}

/* ------------------------------------------------------------ the worker -- */

let registration: ServiceWorkerRegistration | null = null;

async function worker(): Promise<ServiceWorkerRegistration> {
  if (registration) return registration;
  // Registered under the app's own base so it also works from a subpath on
  // GitHub Pages, where the site is not at the root of the domain.
  const base = import.meta.env.BASE_URL || '/';
  registration = await navigator.serviceWorker.register(`${base}sw.js`, { scope: base });
  await navigator.serviceWorker.ready;
  return registration;
}

/* ------------------------------------------------------------- the store -- */

async function readAll(): Promise<SubsByPerson> {
  try {
    const snapshot = await getDoc(doc(db, CONFIG, SUBS_DOC));
    return snapshot.exists() ? ((snapshot.data() as { subs?: SubsByPerson }).subs ?? {}) : {};
  } catch {
    return {};
  }
}

/** Whether this device is currently opted in. */
export async function isSubscribed(): Promise<boolean> {
  if (pushSupport().state !== 'ready') return false;
  try {
    const existing = await (await worker()).pushManager.getSubscription();
    return existing !== null && Notification.permission === 'granted';
  } catch {
    return false;
  }
}

/**
 * Turn notifications on for this device.
 *
 * Must be called straight from a tap: Apple only grants permission in response
 * to a real gesture, and a request made any other way is refused outright.
 */
export async function subscribe(person: { personKey: string; deviceId: string }): Promise<{ ok: boolean; reason?: string }> {
  const support = pushSupport();
  if (support.state !== 'ready') return { ok: false, reason: support.reason };

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return { ok: false, reason: 'Notifications were not allowed.' };
  }

  try {
    const registered = await worker();
    const existing = await registered.pushManager.getSubscription();
    const subscription =
      existing ??
      (await registered.pushManager.subscribe({
        // Required, and the only value any browser accepts.
        userVisibleOnly: true,
        applicationServerKey: fromBase64Url(VAPID_PUBLIC_KEY) as BufferSource,
      }));

    const raw = subscription.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
    if (!raw.endpoint || !raw.keys?.p256dh || !raw.keys?.auth) {
      return { ok: false, reason: 'This browser did not return a usable subscription.' };
    }

    const key = person.personKey;
    if (!key) return { ok: false, reason: 'Enter your first and last name first.' };
    const record: StoredSubscription = {
      endpoint: raw.endpoint,
      keys: { p256dh: raw.keys.p256dh, auth: raw.keys.auth },
      deviceId: person.deviceId,
      savedAt: new Date().toISOString(),
    };
    // Keyed by device, so signing in on a phone and a laptop reaches both and
    // opting in twice on one device does not double up.
    await setDoc(doc(db, CONFIG, SUBS_DOC), { subs: { [key]: { [person.deviceId]: record } } }, { merge: true });
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'Could not turn notifications on.' };
  }
}

/** Turn them off again, on this device only. */
export async function unsubscribe(person: { personKey: string; deviceId: string }): Promise<void> {
  try {
    const existing = await (await worker()).pushManager.getSubscription();
    if (existing) await existing.unsubscribe();
  } catch {
    // Even if the browser will not let go, stop sending to it.
  }
  try {
    const key = person.personKey;
    if (!key) return;
    await setDoc(
      doc(db, CONFIG, SUBS_DOC),
      { subs: { [key]: { [person.deviceId]: deleteField() } } },
      { merge: true },
    );
  } catch {
    // Nothing to undo locally; the next send will drop a dead endpoint anyway.
  }
}

/* -------------------------------------------------------------- sending -- */

export interface PushMessage {
  title: string;
  body: string;
  /** Where tapping it should land, relative to the app. */
  url?: string;
  tag?: string;
}

/**
 * Tell some people something.
 *
 * Never throws and never blocks anything important: an invitation that cannot
 * be announced is still an invitation. Endpoints the push service reports as
 * retired are cleaned up as we go, so a reinstalled phone does not collect
 * dead rows forever.
 */
export async function notifyPeople(personKeys: string[], message: PushMessage): Promise<number> {
  const wanted = personKeys.filter(Boolean);
  if (wanted.length === 0) return 0;

  const all = await readAll();
  const base = import.meta.env.BASE_URL || '/';
  const payload = {
    title: message.title,
    body: message.body,
    url: message.url ? `${base}${message.url.replace(/^\//, '')}` : base,
    icon: `${base}icon-192.png`,
    tag: message.tag,
  };

  const dead: { key: string; deviceId: string }[] = [];
  let sent = 0;

  await Promise.all(
    wanted.flatMap((key) =>
      Object.values(all[key] ?? {}).map(async (record) => {
        const result = await sendPush(record, payload, {
          publicKey: VAPID_PUBLIC_KEY,
          privateKey: VAPID_PRIVATE_KEY,
          subject: VAPID_SUBJECT,
        });
        if (result.ok) sent += 1;
        else if (result.gone) dead.push({ key, deviceId: record.deviceId });
      }),
    ),
  );

  if (dead.length > 0) {
    try {
      const patch: Record<string, Record<string, unknown>> = {};
      for (const entry of dead) {
        patch[entry.key] = { ...(patch[entry.key] ?? {}), [entry.deviceId]: deleteField() };
      }
      await setDoc(doc(db, CONFIG, SUBS_DOC), { subs: patch }, { merge: true });
    } catch {
      // Tidying is a convenience, never a reason to report a failed send.
    }
  }
  return sent;
}

/** Send a notification to this device, to prove the opt-in worked. */
export async function sendTestToSelf(personKey: string): Promise<boolean> {
  return (
    (await notifyPeople([personKey], {
      title: 'Notifications are on',
      body: "That's what an invite will look like.",
      tag: 'test',
    })) > 0
  );
}
