import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { Banner, SportPill, Spinner } from '../components/ui';
import { countEntrants, declineInvitation, joinContest, listenContest } from '../lib/db';
import { adoptContestGroup } from '../lib/catchUp';
import { acknowledgeLateEntry, LateEntryWarning } from '../components/LateEntryWarning';
import { deriveStatus, formatDateTime, formatGameTime, lateEntryOpen } from '../lib/engine/contestState';
import { formatWager } from '../lib/engine/wager';
import { useSession } from '../state/SessionContext';
import type { Contest } from '../types';

/**
 * An invitation, opened: what the contest is, and a straight yes or no.
 *
 * Every invite lands here, from a notification, the notification history or
 * the Contests list, so accepting is always a decision rather than a side
 * effect of looking. Someone already in goes straight to the contest.
 */
export function InvitePage() {
  const { contestId } = useParams<{ contestId: string }>();
  const { uid, personKey, isAdmin } = useSession();
  const navigate = useNavigate();
  const [contest, setContest] = useState<Contest | null | undefined>(undefined);
  const [entrants, setEntrants] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!contestId) return;
    return listenContest(contestId, setContest, () => setContest(null));
  }, [contestId]);

  useEffect(() => {
    if (!contestId) return;
    let cancelled = false;
    void countEntrants(contestId)
      .then((count) => !cancelled && setEntrants(count))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [contestId]);

  if (contest === undefined) {
    return (
      <main className="page">
        <Spinner label="Loading invite" />
      </main>
    );
  }
  if (contest === null) {
    return (
      <main className="page">
        <Banner tone="bad">This contest no longer exists.</Banner>
        <Link to="/" className="btn btn--block" style={{ marginTop: 12 }}>
          Back to contests
        </Link>
      </main>
    );
  }

  // Already in, or theirs to run: nothing to accept.
  if (contest.members.includes(uid) || contest.ownerId === uid || isAdmin) {
    return <Navigate to={`/contest/${contest.id}`} replace state={{ accepted: true }} />;
  }

  const status = deriveStatus(contest);
  const named = Boolean(personKey && (contest.inviteKeys ?? []).includes(personKey));
  const declined = (contest.declinedBy ?? []).includes(uid);
  const sports = contest.sports ?? [];

  const accept = () => {
    setBusy(true);
    // The write syncs on its own; opening the contest need not wait for it.
    void joinContest(contest.id, uid);
    // No group needed to accept. Someone not in one yet joins the contest's
    // group, as joining by code does, so future invites reach them.
    void adoptContestGroup(contest, personKey);
    // Joining late was already asked about and agreed to here.
    if (status !== 'open') acknowledgeLateEntry(contest.id);
    navigate(`/contest/${contest.id}`, { replace: true, state: { accepted: true } });
  };
  const decline = () => {
    setBusy(true);
    void declineInvitation(contest.id, uid);
    navigate('/', { replace: true });
  };

  return (
    <main className="page invite">
      <div className="eyebrow">{named ? `${contest.ownerName || 'Someone'} invited you` : `From ${contest.ownerName || 'your group'}`}</div>
      <h1 className="contest-title">{contest.name}</h1>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        {sports.map((sport) => (
          <SportPill key={sport} sport={sport} />
        ))}
      </div>

      {status !== 'open' && lateEntryOpen(contest) ? (
        <div style={{ marginTop: 14 }}>
          <LateEntryWarning
            contest={contest}
            busy={busy}
            onContinue={accept}
            onBack={declined ? () => navigate('/', { replace: true }) : decline}
          />
        </div>
      ) : null}

      <div className="settings" style={{ marginTop: 14 }}>
        <div className="settings__row">
          <span className="settings__text">Locks</span>
          <span className="invite__value">{formatDateTime(contest.lockTime)}</span>
        </div>
        <div className="settings__row">
          <span className="settings__text">Games</span>
          <span className="invite__value">{contest.games.length}</span>
        </div>
        <div className="settings__row">
          <span className="settings__text">Entered so far</span>
          <span className="invite__value">{entrants ?? contest.entrantCount ?? 0}</span>
        </div>
        <div className="settings__row">
          <span className="settings__text">Money</span>
          <span className="invite__value">
            {contest.wager ? `${formatWager(contest.wager.amount)} per person, optional` : 'Just for fun'}
          </span>
        </div>
      </div>

      {contest.games.length > 0 ? (
        <>
          <div className="settings-label">Games</div>
          <div className="settings">
            {contest.games.map((game) => (
              <div className="settings__row" key={`${game.sport}-${game.id}`}>
                <span className="settings__text">
                  {game.away.abbreviation} @ {game.home.abbreviation}
                </span>
                <span className="invite__value invite__value--faint">{formatGameTime(game.startTime)}</span>
              </div>
            ))}
          </div>
        </>
      ) : null}

      {status !== 'open' && !lateEntryOpen(contest) ? (
        <>
          <Banner tone="warn">This contest has already started, so it can't be joined anymore.</Banner>
          <Link to={`/contest/${contest.id}`} className="btn btn--block" style={{ marginTop: 12 }}>
            See the leaderboard
          </Link>
        </>
      ) : (
        <>
          {status !== 'open' ? null : (
            <>
              {declined ? (
                <p className="tiny muted" style={{ margin: '14px 0 0' }}>
                  You declined this one. You can still accept it until it locks.
                </p>
              ) : null}
              <div className="invite__actions">
                {!declined ? (
                  <button type="button" className="btn btn--lg" disabled={busy} onClick={decline}>
                    Decline
                  </button>
                ) : null}
                <button type="button" className="btn btn--lg btn--primary" disabled={busy} onClick={accept}>
                  Accept
                </button>
              </div>
            </>
          )}
        </>
      )}
    </main>
  );
}
