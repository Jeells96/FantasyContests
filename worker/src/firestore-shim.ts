/**
 * The app's database code, as the worker runs it.
 *
 * The app talks to Firestore through 'firebase/firestore', which keeps a live
 * connection open — something a Cloudflare Worker cannot hold. The worker is
 * built with 'firebase/firestore' pointed here instead: the same calls on
 * Firestore's lite (plain request/response) client. The worker never listens
 * for changes, so live listeners are simply not available.
 */
export * from '@firebase/firestore/lite';
export { getCount as getCountFromServer } from '@firebase/firestore/lite';

export function onSnapshot(): never {
  throw new Error('Live listeners are not available in the worker.');
}
