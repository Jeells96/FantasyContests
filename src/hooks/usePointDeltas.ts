import { useEffect, useMemo, useRef, useState } from 'react';
import type { ContestPlayer } from '../types';

/** Ignore rounding noise. */
const MIN_DELTA = 0.05;
/** How long a "+4.6" stays up: a quick flash, not a standing label. */
const SHOW_MS = 4_000;

/**
 * Tracks the points each player just gained or lost, so every view can show a
 * green "+4.6" — or a red "-2.0" — on whoever it belongs to.
 *
 * The badges belong to the latest play and last a few seconds: they flash up
 * when the points land and clear on their own, so a lineup at rest shows just
 * its totals. Several players can be lit at once if they scored on the same
 * play. The first
 * snapshot after a page load is adopted silently, since opening mid-game should
 * not light up everyone who has scored all afternoon.
 */
/**
 * What moved between two snapshots of the pool, ignoring rounding noise and
 * players who were not in the earlier one (they have no baseline to move from).
 */
export function pointChanges(
  before: Map<string, number>,
  next: Map<string, number>,
): Map<string, number> {
  const changes = new Map<string, number>();
  for (const [id, points] of next.entries()) {
    if (!before.has(id)) continue;
    const delta = Math.round((points - (before.get(id) ?? 0)) * 100) / 100;
    if (Math.abs(delta) >= MIN_DELTA) changes.set(id, delta);
  }
  return changes;
}

export function usePointDeltas(players: ContestPlayer[], enabled: boolean): Map<string, number> {
  const previous = useRef<Map<string, number> | null>(null);
  const [recorded, setRecorded] = useState<Map<string, number>>(new Map());

  useEffect(() => {
    // The pool arrives after the first render. Treating that empty first
    // snapshot as a baseline would score everyone's whole total as a gain.
    if (players.length === 0) return;

    const next = new Map(players.map((player) => [player.id, player.normalizedPoints ?? 0]));
    const before = previous.current;
    previous.current = next;
    if (!before || before.size === 0 || !enabled) return;

    const changes = pointChanges(before, next);
    if (changes.size === 0) return;
    setRecorded(changes);
  }, [players, enabled]);

  // Clear them a few seconds later, unless a newer play has replaced them.
  useEffect(() => {
    if (recorded.size === 0) return;
    const timer = window.setTimeout(() => setRecorded(new Map()), SHOW_MS);
    return () => window.clearTimeout(timer);
  }, [recorded]);

  return useMemo(() => recorded, [recorded]);
}
