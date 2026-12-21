import { useEffect, useMemo, useState } from 'react';
import { loadPeople, type Person } from '../lib/people';
import { notifyPeople } from '../lib/push/notify';
import { patchContest } from '../lib/db';
import { deriveStatus } from '../lib/engine/contestState';
import { useSession } from '../state/SessionContext';
import type { Contest, Standing } from '../types';

/** "1 day 3 hours", "5 hours", "40 minutes". */
export function timeLeft(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'}`;
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return `${days} day${days === 1 ? '' : 's'}${rest ? ` ${rest} hour${rest === 1 ? '' : 's'}` : ''}`;
}

export function nudgeMessage(contestName: string, msLeft: number): { title: string; body: string } {
  return {
    title: contestName,
    body: `Looks like you haven't joined ${contestName} yet. You still have ${timeLeft(msLeft)} until it starts!`,
  };
}

/**
 * The creator's nudge: everyone invited who has not put a lineup in, and one
 * button to remind them. Only while the contest is still open.
 */
export function RemindInvitees({ contest, standings }: { contest: Contest; standings: Standing[] }) {
  const { personKey } = useSession();
  const [people, setPeople] = useState<Record<string, Person> | null>(null);
  const [sent, setSent] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  /** People unchecked: everyone starts checked. */
  const [skipped, setSkipped] = useState<Set<string>>(new Set());

  useEffect(() => {
    let cancelled = false;
    void loadPeople().then((directory) => !cancelled && setPeople(directory));
    return () => {
      cancelled = true;
    };
  }, []);

  const waiting = useMemo(() => {
    if (!people) return [];
    const entered = new Set(standings.filter((row) => row.submitted).map((row) => row.uid));
    const declined = new Set(contest.declinedBy ?? []);
    const idsOf = (key: string) => {
      const person = people[key];
      return person ? [person.uid, ...person.deviceIds].filter(Boolean) : [];
    };
    return (contest.invites ?? [])
      .filter((invite) => invite.key !== personKey)
      .filter((invite) => !(contest.uninvitedKeys ?? []).includes(invite.key))
      .filter((invite) => !idsOf(invite.key).some((id) => entered.has(id) || declined.has(id)))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }, [people, standings, contest, personKey]);

  if (deriveStatus(contest) !== 'open' || !people || waiting.length === 0) return null;

  const lastSent = contest.nudgedAt ? Date.parse(contest.nudgedAt) : NaN;
  const ago = Number.isFinite(lastSent) ? Math.round((Date.now() - lastSent) / 60_000) : null;

  const chosen = waiting.filter((invite) => !skipped.has(invite.key));

  async function remind() {
    if (chosen.length === 0) return;
    setBusy(true);
    try {
      const msLeft = Date.parse(contest.lockTime) - Date.now();
      await notifyPeople(
        chosen.map((invite) => invite.key),
        { ...nudgeMessage(contest.name, msLeft), url: `invite/${contest.id}`, tag: `nudge-${contest.id}` },
        { kind: 'invite', from: personKey },
      );
      await patchContest(contest.id, { nudgedAt: new Date().toISOString() }).catch(() => undefined);
      setSent(chosen.length);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <div className="section-title">
        <h2 style={{ fontSize: 15 }}>Haven't joined yet</h2>
        <span className="tiny faint">{waiting.length}</span>
      </div>
      <div className="invitepick" style={{ marginTop: 0 }}>
        {waiting.length > 1 ? (
          <div className="invitepick__bulk">
            <button type="button" className="linkbtn" onClick={() => setSkipped(new Set())}>
              Select all
            </button>
            <button
              type="button"
              className="linkbtn"
              onClick={() => setSkipped(new Set(waiting.map((invite) => invite.key)))}
            >
              Clear all
            </button>
          </div>
        ) : null}
        {waiting.map((invite) => (
          <label className="invitepick__row" key={invite.key}>
            <input
              type="checkbox"
              checked={!skipped.has(invite.key)}
              disabled={sent !== null}
              onChange={(event) =>
                setSkipped((current) => {
                  const next = new Set(current);
                  if (event.target.checked) next.delete(invite.key);
                  else next.add(invite.key);
                  return next;
                })
              }
            />
            <span className="invitepick__name">{invite.displayName}</span>
          </label>
        ))}
      </div>
      <button
        type="button"
        className="btn btn--block"
        style={{ marginTop: 10 }}
        disabled={busy || sent !== null || chosen.length === 0}
        onClick={() => void remind()}
      >
        {sent !== null
          ? `Reminder sent to ${sent} ✓`
          : busy
            ? 'Sending…'
            : chosen.length === 0
              ? 'Choose who to remind'
              : `Remind ${chosen.length} ${chosen.length === 1 ? 'person' : 'people'}`}
      </button>
      {ago !== null && sent === null ? (
        <p className="tiny faint" style={{ margin: '8px 0 0' }}>
          Last reminder {ago < 60 ? `${Math.max(1, ago)} min` : timeLeft(ago * 60_000)} ago.
        </p>
      ) : null}
    </div>
  );
}
