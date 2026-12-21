/**
 * The service worker's push and click handling.
 *
 * A real push cannot be delivered from this container — Chromium here cannot
 * reach a push service to subscribe — so the worker is loaded with a stand-in
 * `self` and the events it listens for are dispatched by hand. That covers the
 * part of the path this repository actually owns: what a notification says,
 * how repeats collapse, and where a tap lands.
 *
 *   npm run check:sw
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

let pass = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail?: string): void {
  if (condition) pass += 1;
  else failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
}

interface Shown {
  title: string;
  options: Record<string, unknown>;
}

function loadWorker() {
  const listeners: Record<string, ((event: unknown) => void)[]> = {};
  const shown: Shown[] = [];
  const posted: unknown[] = [];
  const opened: string[] = [];
  const navigated: string[] = [];
  let focused = false;
  const badges: number[] = [];
  let claimed = false;
  let skipped = false;

  const windows: unknown[] = [];

  const self = {
    registration: {
      scope: 'https://jeells96.github.io/FantasyContests/',
      showNotification: (title: string, options: Record<string, unknown>) => {
        shown.push({ title, options });
        return Promise.resolve();
      },
      getNotifications: () => Promise.resolve(shown.map(() => ({}))),
    },
    clients: {
      matchAll: () => Promise.resolve(windows),
      openWindow: (url: string) => {
        opened.push(url);
        return Promise.resolve(null);
      },
      claim: () => {
        claimed = true;
        return Promise.resolve();
      },
    },
    navigator: {
      setAppBadge: (count: number) => {
        badges.push(count);
        return Promise.resolve();
      },
    },
    skipWaiting: () => {
      skipped = true;
    },
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      listeners[type] = [...(listeners[type] ?? []), handler];
    },
  };

  const source = readFileSync(join(process.cwd(), 'public', 'sw.js'), 'utf8');
  vm.runInNewContext(source, { self, URL, Promise, console });

  const fire = async (type: string, event: Record<string, unknown>): Promise<void> => {
    const waits: Promise<unknown>[] = [];
    const full = { ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) };
    for (const handler of listeners[type] ?? []) handler(full);
    await Promise.all(waits);
  };

  return {
    fire,
    shown,
    posted,
    opened,
    navigated,
    windows,
    state: () => ({ claimed, skipped, focused }),
    badges,
    addWindow: (url: string) =>
      windows.push({
        url,
        focus: () => {
          focused = true;
          return Promise.resolve();
        },
        navigate: (to: string) => {
          navigated.push(to);
          return Promise.resolve();
        },
        postMessage: (message: unknown) => posted.push(message),
      }),
    listeners,
  };
}

void (async () => {
  /* ------------------------------------------------- a normal invitation -- */
  {
    const worker = loadWorker();
    worker.addWindow('https://jeells96.github.io/FantasyContests/');
    const payload = {
      title: 'You have been invited',
      body: 'Jeells invited you to Sunday Showdown',
      url: 'https://jeells96.github.io/FantasyContests/contest/abc123',
      tag: 'invite-abc123',
    };
    await worker.fire('push', { data: { json: () => payload } });

    check('a push raises exactly one notification', worker.shown.length === 1, `${worker.shown.length}`);
    const shown = worker.shown[0];
    check('it uses the sender’s words', shown?.title === payload.title && shown?.options.body === payload.body);
    check(
      'repeats about one contest collapse',
      shown?.options.tag === 'invite-abc123',
      String(shown?.options.tag),
    );
    check('tapping it knows where to go', (shown?.options.data as { url: string })?.url === payload.url);
    check('an open app is told as well', worker.posted.length === 1);
    check('the Home Screen icon gets a badge', worker.badges[0] === 1, JSON.stringify(worker.badges));
    await worker.fire('push', { data: { json: () => ({ ...payload, tag: 'invite-other' }) } });
    check('a second one counts up', worker.badges[1] === 2, JSON.stringify(worker.badges));
    check(
      'the message carries the payload',
      JSON.stringify((worker.posted[0] as { payload: unknown })?.payload) === JSON.stringify(payload),
    );
  }

  /* --------------------------------------- a push with nothing attached -- */
  {
    const worker = loadWorker();
    await worker.fire('push', { data: null });
    check('a payloadless push still says something', worker.shown.length === 1);
    check(
      'and it is not blank',
      Boolean(worker.shown[0]?.title) && Boolean(worker.shown[0]?.options.body),
      JSON.stringify(worker.shown[0]),
    );
  }

  /* ------------------------------------------------ a malformed payload -- */
  {
    const worker = loadWorker();
    await worker.fire('push', {
      data: {
        json: () => {
          throw new Error('not json');
        },
      },
    });
    check('rubbish in the payload does not lose the notification', worker.shown.length === 1);
  }

  /* ------------------------------------------------------------- tapping -- */
  {
    const worker = loadWorker();
    worker.addWindow('https://jeells96.github.io/FantasyContests/');
    let closed = false;
    await worker.fire('notificationclick', {
      notification: {
        close: () => {
          closed = true;
        },
        data: { url: 'https://jeells96.github.io/FantasyContests/contest/abc123' },
      },
    });
    check('the notification is dismissed', closed);
    check('an app already open is reused, not duplicated', worker.opened.length === 0);
    const told = worker.posted.find((m) => (m as { type?: string }).type === 'open') as { url?: string } | undefined;
    check('and it is told to go to the contest', told?.url?.includes('/contest/abc123') === true, JSON.stringify(worker.posted));
    check('the window is brought forward', worker.state().focused);
  }

  /* -------------------------------------------- tapping with nothing open -- */
  {
    const worker = loadWorker();
    await worker.fire('notificationclick', {
      notification: { close: () => undefined, data: { url: 'https://jeells96.github.io/FantasyContests/contest/xyz' } },
    });
    check('with no app open, one is opened', worker.opened.length === 1, JSON.stringify(worker.opened));
    check('at the right place', worker.opened[0]?.includes('/contest/xyz') === true);
  }

  /* ------------------------------------- a window from somewhere else is ignored */
  {
    const worker = loadWorker();
    worker.addWindow('https://example.com/');
    await worker.fire('notificationclick', {
      notification: { close: () => undefined, data: { url: 'https://jeells96.github.io/FantasyContests/contest/xyz' } },
    });
    check('an unrelated tab is not hijacked', worker.navigated.length === 0 && worker.posted.length === 0 && worker.opened.length === 1);
  }

  /* ------------------------------------------------------------ lifecycle -- */
  {
    const worker = loadWorker();
    await worker.fire('install', {});
    await worker.fire('activate', {});
    check('a new worker takes over immediately', worker.state().skipped && worker.state().claimed);
  }

  console.log(`\n${pass} checks passed`);
  if (failures.length > 0) {
    console.error(`${failures.length} FAILED:`);
    for (const failure of failures) console.error(`  ✗ ${failure}`);
    process.exit(1);
  }
  console.log('service worker checks OK');
})();
