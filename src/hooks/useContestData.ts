import { useEffect, useMemo, useState } from 'react';
import {
  getMyEntry,
  listenContest,
  listenEntries,
  listenMyEntry,
  listenPool,
  listenStandings,
} from '../lib/db';
import { isContestLocked, deriveStatus } from '../lib/engine/contestState';
import type { Contest, ContestPlayer, Entry, Standing } from '../types';

export interface ContestData {
  contest: Contest | null;
  players: ContestPlayer[];
  playersById: Map<string, ContestPlayer>;
  standings: Standing[];
  entries: Entry[];
  myEntry: Entry | null;
  locked: boolean;
  status: Contest['status'];
  loading: boolean;
  error: string | null;
}

/**
 * Realtime contest state.
 *
 * The entries listener is only attached once the contest has locked, because
 * before that the security rules (correctly) refuse to list other people's
 * lineups. Everything else streams from Firestore, so scores update without the
 * user refreshing.
 */
export function useContestData(contestId: string | undefined, uid: string | null): ContestData {
  const [contest, setContest] = useState<Contest | null>(null);
  const [players, setPlayers] = useState<ContestPlayer[]>([]);
  const [standings, setStandings] = useState<Standing[]>([]);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [myEntry, setMyEntry] = useState<Entry | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!contestId) return;
    setLoading(true);
    const unsubscribers = [
      listenContest(
        contestId,
        (next) => {
          setContest(next);
          setLoading(false);
        },
        (e) => setError(e.message),
      ),
      listenPool(contestId, setPlayers, (e) => setError(e.message)),
      listenStandings(contestId, setStandings, () => undefined),
    ];
    return () => unsubscribers.forEach((fn) => fn());
  }, [contestId]);

  useEffect(() => {
    if (!contestId || !uid) return;
    return listenMyEntry(contestId, uid, setMyEntry, () => undefined);
  }, [contestId, uid]);

  const locked = useMemo(
    () => (contest ? isContestLocked(contest) : false),
    // `tick` re-evaluates the lock as the clock passes the first game time.
    [contest, tick],
  );

  useEffect(() => {
    if (!contest || locked) return;
    const interval = window.setInterval(() => setTick((t) => t + 1), 1000);
    return () => window.clearInterval(interval);
  }, [contest, locked]);

  /*
   * With late entries on, the security rules keep entries from being listed
   * until the last game starts (they are still being written). Each one can
   * still be read by its entrant's id, so they are read one by one from the
   * standings instead, and again as late lineups come in.
   */
  const [listRefused, setListRefused] = useState(false);
  useEffect(() => {
    if (!contestId || !locked) {
      setEntries([]);
      setListRefused(false);
      return;
    }
    setListRefused(false);
    return listenEntries(contestId, setEntries, () => setListRefused(true));
  }, [contestId, locked]);

  const standingsKey = standings.map((row) => `${row.uid}:${(row as { updatedAt?: string }).updatedAt ?? ''}`).join('|');
  useEffect(() => {
    if (!contestId || !locked || !listRefused) return;
    let cancelled = false;
    const load = async () => {
      const found = await Promise.all(standings.map((row) => getMyEntry(contestId, row.uid).catch(() => null)));
      if (!cancelled) setEntries(found.filter((entry): entry is Entry => Boolean(entry)));
    };
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contestId, locked, listRefused, standingsKey]);

  // The day each game is on, when the slate spans more than one.
  const gamesKey = (contest?.games ?? []).map((game) => `${game.sport}:${game.id}:${game.startTime}`).join('|');
  const gameDays = useMemo(() => {
    const games = contest?.games ?? [];
    const dates = new Set(games.map((game) => new Date(game.startTime).toDateString()));
    if (dates.size < 2) return null;
    return new Map(
      games.map((game) => [
        `${game.sport}:${game.id}`,
        new Date(game.startTime).toLocaleDateString(undefined, { weekday: 'short' }),
      ]),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gamesKey]);
  const dayed = useMemo(
    () =>
      gameDays
        ? players.map((player) => ({ ...player, gameDay: gameDays.get(`${player.sport}:${player.gameId}`) }))
        : players,
    [players, gameDays],
  );
  const playersById = useMemo(() => new Map(dayed.map((player) => [player.id, player])), [dayed]);
  const status = useMemo(() => (contest ? deriveStatus(contest) : 'open'), [contest, tick]);

  return { contest, players: dayed, playersById, standings, entries, myEntry, locked, status, loading, error };
}
