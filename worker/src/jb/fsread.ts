/* Jaren's Bets: shared Firestore docs, read once at the edge for everyone.
 *
 * Phones used to read each shared doc (season record, tonight's locks, the
 * props model, settings) straight from Firestore — one read per doc per phone
 * per open, against a 50,000-a-day free quota, and several round trips before
 * a screen could draw. Here a phone asks for all the docs it needs in ONE
 * request; each doc is fetched from Firestore at most once a minute per
 * Cloudflare location and handed to everyone in between.
 *
 * Read-only, and only the projects and paths Jaren's Bets' pages already read
 * with their public web keys — nothing here is reachable that a page could not
 * already read itself. A doc that fails upstream comes back as {err} so the
 * phone reads that one directly instead.
 */

const PROJECTS: Record<string, { id: string; key: string; ok: RegExp }> = {
  // NFL / NBA / NHL / NASCAR apps
  n: { id: 'nflbets-45561', key: 'AIzaSyAznP57admgAtnJqnMu7uJ6WZYpYjrIP3g', ok: /^[a-z][a-z_]*\/[A-Za-z0-9_-]+$/ },
  // the Board's settings project: only Diamond IQ's published picks and settings
  a: { id: 'mlb-bets-d196c', key: 'AIzaSyAm8TgK3Hl5ndWmqpYlBJs-u64JbeIg2W0', ok: /^(fable_hits|fable_settings)\/[A-Za-z0-9_-]+$/ },
};
const TTL_MS = 60_000;
const MAX_DOCS = 24;

type Entry = { at: number; status: number; body: string };
const memo = new Map<string, Entry>();   // per isolate; the edge cache below is shared per location

async function one(p: string, path: string, ctx?: { waitUntil(x: Promise<unknown>): void }): Promise<{ status: number; body: string; src: string }> {
  const P = PROJECTS[p];
  const k = p + ':' + path;
  const m = memo.get(k);
  if (m && Date.now() - m.at < TTL_MS) return { status: m.status, body: m.body, src: 'mem' };
  const cacheKey = new Request('https://jb-fs.cache/' + P.id + '/' + path);
  const cache = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const body = await hit.text(), status = Number(hit.headers.get('x-status') || 200);
        memo.set(k, { at: Date.now(), status, body });
        return { status, body, src: 'edge' };
      }
    } catch { /* cache unavailable: read upstream */ }
  }
  const url = 'https://firestore.googleapis.com/v1/projects/' + P.id + '/databases/(default)/documents/' + path + '?key=' + P.key;
  const r = await fetch(url, { headers: { Accept: 'application/json' } });
  const body = await r.text();
  if (r.ok || r.status === 404) {   // a missing doc is an answer too; quota/permission errors are not kept
    memo.set(k, { at: Date.now(), status: r.status, body });
    if (cache) {
      const put = cache.put(cacheKey, new Response(body, { headers: { 'Cache-Control': 'max-age=' + TTL_MS / 1000, 'x-status': String(r.status), 'Content-Type': 'application/json' } })).catch(() => {});
      if (ctx) ctx.waitUntil(put); else await put;
    }
  }
  return { status: r.status, body, src: 'origin' };
}

/** GET /jb/fs?d=n:nhl/today|n:nhl/allTime|a:fable_settings/bars */
export async function fsRead(url: URL, ctx?: { waitUntil(x: Promise<unknown>): void }): Promise<Response> {
  const headers = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const want = (url.searchParams.get('d') || '').split('|').filter(Boolean).slice(0, MAX_DOCS);
  const out: Record<string, unknown> = {};
  const src: Record<string, string> = {};
  await Promise.all(want.map(async (w) => {
    const i = w.indexOf(':'), p = w.slice(0, i), path = w.slice(i + 1);
    const P = PROJECTS[p];
    if (!P || !P.ok.test(path)) { out[w] = { err: 403 }; return; }
    try {
      const r = await one(p, path, ctx);
      src[w] = r.src;
      if (r.status === 404) out[w] = null;
      else if (r.status >= 200 && r.status < 300) out[w] = JSON.parse(r.body);
      else out[w] = { err: r.status };
    } catch (e) { out[w] = { err: 502 }; }
  }));
  return new Response(JSON.stringify({ docs: out, src }), { headers });
}
