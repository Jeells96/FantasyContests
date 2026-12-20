import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Link } from 'react-router-dom';
import { ContestCard, CompletedContestRow } from '../components/ContestCard';
import { Banner, Spinner } from '../components/ui';
import {
  countEntrants,
  declineInvitation,
  findContestByJoinCode,
  getMyEntry,
  joinContest,
  listenMyContests,
  listenMyInvitations,
  listenPoolContests,
} from '../lib/db';
import { hasSpread } from '../lib/engine/spread';
import { deriveStatus, formatDateTime } from '../lib/engine/contestState';
import { useLiveContestsSync } from '../hooks/useLiveSync';
import { adoptContestGroup } from '../lib/catchUp';
import { enteredContests } from '../lib/identity';
import { useSession } from '../state/SessionContext';
import { loadPeople } from '../lib/people';
import { formatWager } from '../lib/engine/wager';
import type { Contest, ContestStatus } from '../types';

type Tab = 'live' | 'upcoming' | 'completed';

export function HomePage() {
  const { uid, personKey } = useSession();
  const [picked, setPicked] = useState<Tab | null>(null);
  const [contests, setContests] = useState<Contest[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [openPicks, setOpenPicks] = useState<Record<string, number>>({});
  const [invitations, setInvitations] = useState<Contest[]>([]);
  const [poolContests, setPoolContests] = useState<Contest[]>([]);
  const [myPools, setMyPools] = useState<string[]>([]);
  const [, setTick] = useState(0);
  const entered = useMemo(() => enteredContests(), []);

  // Only the contests this device started or joined with a code.
  useEffect(
    () =>
      listenMyContests(
        uid,
        (next) => setContests(next),
        (e) => setError(e.message),
      ),
    [uid],
  );

  // Contests somebody invited this name to, which need no code.
  useEffect(() => {
    if (!personKey) return;
    return listenMyInvitations(personKey, uid, setInvitations);
  }, [personKey, uid]);

  // Which circles this person belongs to; a contest from one is theirs to see.
  useEffect(() => {
    if (!personKey) return;
    let cancelled = false;
    void loadPeople().then((people) => {
      if (!cancelled) setMyPools(people[personKey]?.pools ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, [personKey]);

  // Anything started by someone who shares a pool, without anyone being named.
  useEffect(() => {
    if (myPools.length === 0) {
      setPoolContests([]);
      return;
    }
    return listenPoolContests(myPools, uid, setPoolContests, () => undefined);
  }, [myPools, uid]);

  // The list is the other page people leave open, so it keeps live contests
  // scoring rather than leaving that to whoever has a contest page up.
  useLiveContestsSync(contests);

  // Re-render every second so the countdown to lock runs here too, not only on
  // the contest page.
  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Entry counts come from an aggregation query rather than the contest
  // document, so the number is live without anyone writing to the contest.
  useEffect(() => {
    if (!contests || contests.length === 0) return;
    let cancelled = false;
    void Promise.all(
      contests.map(async (contest) => [contest.id, await countEntrants(contest.id).catch(() => contest.entrantCount)] as const),
    ).then((pairs) => {
      if (!cancelled) setCounts(Object.fromEntries(pairs));
    });
    return () => {
      cancelled = true;
    };
  }, [contests]);

  // A line that posted after someone entered is worth telling them about.
  useEffect(() => {
    const waiting = (contests ?? []).filter(
      (contest) => contest.gameWinner.enabled && deriveStatus(contest) === 'open' && contest.games.some(hasSpread),
    );
    if (waiting.length === 0) return;
    let cancelled = false;
    void Promise.all(
      waiting.map(async (contest) => {
        const entry = await getMyEntry(contest.id, uid).catch(() => null);
        if (!entry) return [contest.id, 0] as const;
        const missing = contest.games.filter((game) => hasSpread(game) && !entry.picks?.[game.id]).length;
        return [contest.id, missing] as const;
      }),
    ).then((pairs) => {
      if (!cancelled) setOpenPicks(Object.fromEntries(pairs));
    });
    return () => {
      cancelled = true;
    };
  }, [contests, uid]);

  /*
   * Everything this person could join but has not: named invitations and
   * anything from a pool they are in. The same contest can arrive both ways, so
   * it is listed once.
   */
  const waiting = useMemo(() => {
    const byId = new Map<string, Contest>();
    for (const contest of [...invitations, ...poolContests]) byId.set(contest.id, contest);
    return [...byId.values()].sort((a, b) => a.lockTime.localeCompare(b.lockTime));
  }, [invitations, poolContests]);

  const grouped = useMemo(() => {
    const map = new Map<ContestStatus, Contest[]>();
    for (const contest of contests ?? []) {
      const status = deriveStatus(contest);
      map.set(status, [...(map.get(status) ?? []), contest]);
    }
    for (const [status, list] of map.entries()) {
      map.set(
        status,
        list.sort((a, b) =>
          status === 'complete' ? b.lockTime.localeCompare(a.lockTime) : a.lockTime.localeCompare(b.lockTime),
        ),
      );
    }
    return map;
  }, [contests]);

  const live = grouped.get('live') ?? [];
  const upcoming = grouped.get('open') ?? [];
  const completed = grouped.get('complete') ?? [];
  // Open on whatever is happening: live first, then what is coming up.
  const tab: Tab =
    picked ?? (live.length > 0 ? 'live' : upcoming.length + waiting.length > 0 || completed.length === 0 ? 'upcoming' : 'completed');

  const tabs: { key: Tab; label: string; count: number }[] = [
    { key: 'live', label: 'Live', count: live.length },
    { key: 'upcoming', label: 'Upcoming', count: upcoming.length + waiting.length },
    { key: 'completed', label: 'Completed', count: completed.length },
  ];

  return (
    <main className="page page--list">
      <JoinByCode uid={uid} myKey={personKey} known={contests} />

      <div className="tabs tabs--sticky" role="tablist">
        {tabs.map(({ key, label, count }) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={`tab${tab === key ? ' tab--active' : ''}`}
            onClick={() => setPicked(key)}
          >
            {label}
            {count > 0 ? <span className="tab__count">{count}</span> : null}
          </button>
        ))}
      </div>

      {error ? <div className="banner banner--bad">{error}</div> : null}
      {contests === null && !error ? <Spinner label="Loading…" /> : null}

      {contests !== null ? (
        <div className="clist">
          {tab === 'upcoming' && waiting.length > 0 ? (
            <>
              <div className="clist__label">Invited</div>
              {waiting.map((contest) => (
                <Invitation key={contest.id} contest={contest} uid={uid} myKey={personKey} />
              ))}
              {upcoming.length > 0 ? <div className="clist__label">Your contests</div> : null}
            </>
          ) : null}

          {(tab === 'live' ? live : tab === 'upcoming' ? upcoming : []).map((contest) => (
            <ContestCard
              key={contest.id}
              contest={{ ...contest, entrantCount: counts[contest.id] ?? contest.entrantCount }}
              entered={entered.has(contest.id)}
              openPicks={openPicks[contest.id] ?? 0}
            />
          ))}

          {tab === 'completed'
            ? completed.map((contest) => <CompletedContestRow key={contest.id} contest={contest} uid={uid} />)
            : null}

          {tab === 'live' && live.length === 0 ? <EmptyTab text="Nothing live right now." /> : null}
          {tab === 'upcoming' && upcoming.length + waiting.length === 0 ? (
            <EmptyTab text="No upcoming contests.">
              <Link to="/new" className="btn btn--primary">
                Create a contest
              </Link>
            </EmptyTab>
          ) : null}
          {tab === 'completed' && completed.length === 0 ? <EmptyTab text="No finished contests yet." /> : null}
        </div>
      ) : null}
    </main>
  );
}

function EmptyTab({ text, children }: { text: string; children?: React.ReactNode }) {
  return (
    <div className="clist__empty">
      <div>{text}</div>
      {children ? <div style={{ marginTop: 14 }}>{children}</div> : null}
    </div>
  );
}

/** Six digits is the whole door: type a code, land in the contest. */
function JoinByCode({ uid, myKey, known }: { uid: string; myKey: string; known: Contest[] | null }) {
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (code.length !== 6 || busy) return;
    setBusy(true);
    setError(null);
    try {
      // Already a member: skip the write and just open it.
      const mine = known?.find((contest) => contest.joinCode === code);
      if (mine) {
        navigate(`/contest/${mine.id}`);
        return;
      }
      const contest = await findContestByJoinCode(code);
      if (!contest) {
        setError('No contest has that code.');
        return;
      }
      // Firestore applies the membership write locally at once and syncs it when
      // it can, so opening the contest never waits on the round trip.
      void joinContest(contest.id, uid);
      // A code puts you in the contest's group, so its invites reach you too.
      void adoptContestGroup(contest, myKey);
      navigate(`/contest/${contest.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not join that contest');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="joinbar" onSubmit={submit}>
      <div className="joinbar__row">
        <input
          className="input joinbar__input"
          value={code}
          onChange={(event) => {
            setCode(event.target.value.replace(/\D/g, '').slice(0, 6));
            setError(null);
          }}
          inputMode="numeric"
          autoComplete="off"
          placeholder="Enter a contest code"
          aria-label="Six-digit contest code"
        />
        <button type="submit" className="btn btn--primary" disabled={code.length !== 6 || busy}>
          {busy ? <span className="spinner" /> : 'Join'}
        </button>
      </div>
      {error ? <Banner tone="bad">{error}</Banner> : null}
    </form>
  );
}

/** A contest waiting for this name, joinable without a code. */
function Invitation({ contest, uid, myKey }: { contest: Contest; uid: string; myKey: string }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  // Named personally, or simply in the same circle. Saying "invited you" for a
  // contest nobody invited them to is a small lie that reads as a bug.
  const named = Boolean(myKey && (contest.inviteKeys ?? []).includes(myKey));

  return (
    <div className="crow crow--invite">
      <span className="crow__main">
        <span className="crow__name">{contest.name}</span>
        <span className="crow__meta">
          {named ? `${contest.ownerName || 'Someone'} invited you` : `From ${contest.ownerName || 'your group'}`}
          {contest.wager ? ` · ${formatWager(contest.wager.amount)}` : ''} · locks {formatDateTime(contest.lockTime)}
        </span>
      </span>
      <span className="crow__actions">
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            // Only off the invitation list: their code still works if they
            // change their mind.
            void declineInvitation(contest.id, uid);
          }}
        >
          Decline
        </button>
        <button
          type="button"
          className="btn btn--sm btn--primary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            // The write syncs on its own; opening the contest need not wait.
            void joinContest(contest.id, uid);
            navigate(`/contest/${contest.id}`);
          }}
        >
          Join
        </button>
      </span>
    </div>
  );
}
