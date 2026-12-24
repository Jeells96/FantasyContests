import { deleteField, doc, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { fromBase64Url, type PushSubscriptionRecord } from './webpush';

/**
 * Opting in to being told about an invitation.
 *
 * Push costs nothing to send, which is the whole reason it is the mechanism
 * here: a text message has a per-message price and the free carrier gateways
 * that used to stand in for one are being switched off.
 *
 * The browser only ever subscribes. It cannot send: Apple's push service
 * refuses a browser's cross-origin request outright, so a phone has no way to
 * post to another phone's endpoint. Instead the app leaves the message in a
 * queue here and pings the notification worker (worker/), which signs and
 * delivers it within a second or two; the worker also checks the queue every
 * minute in case a ping is lost. No signing key ships in this bundle: only the
 * public half is needed to subscribe, and the private half is a secret on the
 * worker.
 */

/** The public half of this site's VAPID pair; subscriptions are bound to it. */
export const VAPID_PUBLIC_KEY = 'BECeWIvWIQbyoo3WTaPFDrnHA1TnLc6wenFwiSdUNmbn5KvbLvMkTeLt0WuY6YGied1-zhvvrv35edrNgteIzY0';

const CONFIG = 'config';
const SUBS_DOC = 'push-subs';
/** Messages waiting for the sender. */
export const OUTBOX_DOC = 'push-outbox';
/** The worker that sends them. */
const SENDER_URL = 'https://jarens-push.jarens-contests.workers.dev';

/**
 * Tell the sender to look at the queue now. Carries nothing, so it can do no
 * harm; if it is lost the worker's once-a-minute check sends the message anyway.
 */
function pingSender(): void {
  try {
    void fetch(`${SENDER_URL}/flush`, { method: 'POST', keepalive: true }).catch(() => undefined);
  } catch {
    // The minute-by-minute check will pick it up.
  }
}

/** One device somebody has opted in on. */
export interface StoredSubscription extends PushSubscriptionRecord {
  /** Which device this is, so one person can be reached on several. */
  deviceId: string;
  label?: string;
  savedAt: string;
}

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
  // Read through a fallback: this module is also bundled into Node scripts,
  // where import.meta.env does not exist.
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
  const base = env.BASE_URL || '/';
  registration = await navigator.serviceWorker.register(`${base}sw.js`, { scope: base });
  await navigator.serviceWorker.ready;
  return registration;
}

/* ------------------------------------------------------------- the store -- */

/**
 * Already allowed: make sure this phone is registered to receive, without
 * asking anything. Used on every open, so it never calls the permission
 * dialog (which an iPhone only answers from a tap) and never waits on the
 * save. Retries quietly while the app is still starting up.
 */
export async function ensureSubscribed(person: { personKey: string; deviceId: string }): Promise<{ ok: boolean; reason?: string }> {
  if (!('Notification' in window) || Notification.permission !== 'granted') return { ok: false, reason: 'Not allowed yet.' };
  if (!person.personKey) return { ok: false, reason: 'Enter your first and last name first.' };
  let last = 'Could not turn notifications on.';
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const registered = await worker();
      const subscription =
        (await registered.pushManager.getSubscription()) ??
        (await registered.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: fromBase64Url(VAPID_PUBLIC_KEY) as BufferSource,
        }));
      const raw = subscription.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
      if (raw.endpoint && raw.keys?.p256dh && raw.keys?.auth) {
        const record: StoredSubscription = {
          endpoint: raw.endpoint,
          keys: { p256dh: raw.keys.p256dh, auth: raw.keys.auth },
          deviceId: person.deviceId,
          savedAt: new Date().toISOString(),
        };
        // Saved in the background: a slow connection must not hold the app.
        void setDoc(doc(db, CONFIG, SUBS_DOC), { subs: { [person.personKey]: { [person.deviceId]: record } } }, { merge: true }).catch(
          () => undefined,
        );
        return { ok: true };
      }
      last = 'This phone did not return a usable subscription.';
    } catch (error) {
      last = error instanceof Error ? error.message : last;
    }
    await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)));
  }
  return { ok: false, reason: last };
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
 * What a message is, which decides who is allowed to receive it:
 *  - invite: from one player to others; only delivered to someone who shares a
 *    group with the sender and has not switched that sender off.
 *  - admin:  to the site's owner, about something only they can act on.
 *  - test:   switched off; the worker drops any it is sent.
 *  - result: a contest is final — who won, and any money owed.
 *  - payment: one person to another about money between them.
 */
export type MessageKind = 'invite' | 'admin' | 'test' | 'result' | 'payment' | 'reminder' | 'entry' | 'lines' | 'sub';

/** One queued message, as the scheduled sender reads it. */
export interface OutboxItem extends PushMessage {
  to: string[];
  kind: MessageKind;
  /** Who it is from, for invites: the sender's person key. */
  from?: string;
  createdAt: string;
}

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Queue a notification for some people.
 *
 * Each message is written under its own random key with a merge, so two people
 * inviting at the same moment cannot overwrite each other, and the sender can
 * remove exactly what it delivered without touching anything that arrived
 * meanwhile. Never throws: an invitation that cannot be announced is still a
 * perfectly good invitation.
 */
export async function notifyPeople(
  personKeys: string[],
  message: PushMessage,
  meta: { kind: MessageKind; from?: string } = { kind: 'invite' },
): Promise<boolean> {
  const to = [...new Set(personKeys.filter(Boolean))];
  if (to.length === 0) return false;
  const item: OutboxItem = {
    to,
    kind: meta.kind,
    ...(meta.from ? { from: meta.from } : {}),
    title: message.title,
    body: message.body,
    ...(message.url ? { url: message.url } : {}),
    ...(message.tag ? { tag: message.tag } : {}),
    createdAt: new Date().toISOString(),
  };
  try {
    await setDoc(doc(db, CONFIG, OUTBOX_DOC), { pending: { [newId()]: item } }, { merge: true });
    pingSender();
    return true;
  } catch {
    return false;
  }
}
