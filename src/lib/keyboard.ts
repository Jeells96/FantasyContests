/**
 * Put the fixed and sticky bars back after the iPhone keyboard closes.
 *
 * In a Home Screen app, iOS can leave the header and the bottom bars where
 * they were while the keyboard was up: stranded mid-screen, with a gap below.
 * A scroll of zero is enough to make it lay them out again, so do that when a
 * field loses focus and when the visible area grows back to full height.
 */
export function settleAfterKeyboard(): void {
  if (typeof window === 'undefined') return;
  const settle = () => {
    // Twice: once at once, and once after the keyboard's closing animation.
    window.setTimeout(() => window.scrollTo(window.scrollX, window.scrollY), 60);
    window.setTimeout(() => window.scrollTo(window.scrollX, window.scrollY), 350);
  };
  document.addEventListener('focusout', (event) => {
    const target = event.target as HTMLElement | null;
    if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) settle();
  });
  // Left the app with the keyboard up: settle on the way back in too.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') settle();
  });
  const viewport = window.visualViewport;
  if (viewport) {
    let last = viewport.height;
    viewport.addEventListener('resize', () => {
      if (viewport.height > last + 80) settle();
      last = viewport.height;
    });
  }
}
