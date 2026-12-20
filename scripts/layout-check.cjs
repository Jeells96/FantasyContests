/**
 * Nothing may stick out of its box.
 *
 * Loads every screen at four phone widths (320-430px) in light and dark, and
 * reports any element that runs past the screen or past the card it sits in —
 * including content a card silently clips, which is how a long team name came
 * to hide its 💰. Strips that are meant to scroll sideways are ignored.
 *
 * The browser is read-only: every database write is refused before it leaves.
 *
 *   npm run preview -- --port 4330 &     (in another terminal)
 *   LAYOUT_DEVICE=<a device id> npm run check:layout
 *
 * Without LAYOUT_DEVICE the screens render empty, which still checks the
 * chrome but not the lists.
 */
const { chromium } = require('playwright');
// A device id to view real contests through, passed in rather than committed:
// a device id is what grants access to that person's entries.
const DEVICE = process.env.LAYOUT_DEVICE || 'layout-check-device';
const BASE = process.env.LAYOUT_URL || 'http://localhost:4330';
const WIDTHS = [320, 375, 390, 430];
// [label, path, optional clicks in order]
const SCREENS = [
  ['contests', '/', []],
  ['contests-completed', '/', ['Completed']],
  ['profile', '/me', []],
  ['create', '/new', []],
  ['contest-board', '/', ['Divisional series game 3']],
  ['contest-lineup', '/', ['Divisional series game 3', 'My lineup']],
  ['contest-scoring', '/', ['Divisional series game 3', 'Scoring']],
  ['contest-info', '/', ['Divisional series game 3', 'Info']],
  ['admin', '/admin', []],
  ['notifications', '/me/notifications', []],
  ['notifications-open', '/me/notifications', ['Allow invites from']],
  ['inbox', '/me/inbox', []],
];

const findOverflow = () => {
  const vw = document.documentElement.clientWidth;
  const out = [];
  const scrolls = (el) => {
    for (let n = el.parentElement; n; n = n.parentElement) {
      const ox = getComputedStyle(n).overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
    }
    return false;
  };
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (getComputedStyle(el).position === 'fixed') continue;
    if (scrolls(el)) continue;
    const box = el.parentElement?.closest('.card, .settings, .crow, .done-row, .play, .gate__card, .rg-card, .lb-row');
    const limit = box ? box.getBoundingClientRect().right : vw;
    const left = box ? box.getBoundingClientRect().left : 0;
    if (r.right > limit + 1.5 || r.left < left - 1.5) {
      const name = el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '');
      out.push(`${name} [${(el.textContent || '').trim().slice(0, 28)}] sticks out ${Math.round(Math.max(r.right - limit, left - r.left))}px${box ? ' of ' + box.className.split(' ')[0] : ' of screen'}`);
    }
  }
  const doc = document.documentElement;
  if (doc.scrollWidth > doc.clientWidth + 1) out.unshift(`PAGE scrolls sideways by ${doc.scrollWidth - doc.clientWidth}px`);
  return [...new Set(out)].slice(0, 12);
};

(async () => {
  const browser = await chromium.launch();
  let problems = 0;
  for (const scheme of ['light', 'dark']) {
    for (const width of WIDTHS) {
      const ctx = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: scheme, deviceScaleFactor: 1 });
      await ctx.route('**/*', (route) => {
        const url = route.request().url();
        if (url.includes('google.firestore.v1.Firestore/Write') || url.includes(':commit')) return route.abort();
        return route.continue();
      });
      await ctx.addInitScript((id) => {
        localStorage.setItem('fantasycontests.device.v1', id);
        localStorage.setItem('fantasycontests.notifyAsked.v1', '1');
        localStorage.setItem('fantasycontests.identity.v1', JSON.stringify({ firstName: 'Jaren', lastName: 'Eells', displayName: 'Jaren Eells', savedAt: new Date().toISOString() }));
        // Pretend to be opened from the Home Screen, as the app now requires.
        const real = window.matchMedia.bind(window);
        window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {} } : real(q));
      }, DEVICE);
      for (const [label, path, clicks] of SCREENS) {
        if (scheme === 'dark' && width !== 390) continue; // dark: one width is enough for layout
        const page = await ctx.newPage();
        await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(label === 'contests' || label.startsWith('contest-') ? 7000 : 4000);
        for (const text of clicks) {
          await page.getByText(text, { exact: false }).first().click({ timeout: 4000 }).catch(() => {});
          await page.waitForTimeout(1800);
        }
        const found = await page.evaluate(findOverflow);
        if (found.length) {
          problems += found.length;
          console.log(`✗ ${label} @${width} ${scheme}`);
          for (const f of found) console.log('    ' + f);
        }
        await page.close();
      }
      await ctx.close();
    }
  }
  console.log(problems ? `\n${problems} overflow(s) found` : '\nno overflow on any screen');
  await browser.close();
  if (problems) process.exit(1);
})();
