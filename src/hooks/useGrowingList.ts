import { useEffect, useRef, useState } from 'react';

/**
 * Show a long list a page at a time, adding the next page as its end scrolls
 * near. Drawing four hundred player cards at once makes a phone stutter;
 * drawing them as they are reached keeps every one of them a scroll away.
 *
 * `resetKey` starts over from the first page (a new search or filter).
 */
export function useGrowingList(total: number, resetKey: string, page = 40) {
  const [shown, setShown] = useState(page);
  const sentinel = useRef<HTMLDivElement | null>(null);

  useEffect(() => setShown(page), [resetKey, page]);

  useEffect(() => {
    const node = sentinel.current;
    if (!node || shown >= total || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setShown((current) => Math.min(total, current + page));
      },
      // Start drawing the next page well before the end is on screen.
      { rootMargin: '600px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [shown, total, page]);

  return { shown: Math.min(shown, total), sentinel, more: shown < total };
}
