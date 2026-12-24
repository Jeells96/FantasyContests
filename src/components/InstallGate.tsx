import { useEffect, useState } from 'react';
import {
  type Platform,
  canOfferInstall,
  offerInstall,
  onInstallChange,
  platform,
  rememberPendingPath,
  safariVersion,
  wasJustInstalled,
} from '../lib/install';
import { addInvites, findContestByJoinCode } from '../lib/db';
import { adoptContestGroup } from '../lib/catchUp';
import { personKey as keyFor } from '../lib/people';
import { joinGroupByCode } from '../lib/groupJoin';
import { useSession } from '../state/SessionContext';

/**
 * What a browser tab sees instead of the app.
 *
 * The site only runs from the Home Screen, so this is the whole page until it
 * is opened that way. On a phone it asks their name first, so a share link
 * can invite that name right away: an iPhone's Home Screen app keeps its own
 * storage, and typing the same name there finds the invite waiting, with no
 * code to remember.
 */
export function InstallGate() {
  const base = import.meta.env.BASE_URL || '/';
  const os = platform();
  const [, setTick] = useState(0);
  useEffect(() => onInstallChange(() => setTick((n) => n + 1)), []);

  // A share link carries the contest code; keep it so it survives installing.
  const code = new URLSearchParams(window.location.search).get('j');
  const { identity, ready } = useSession();
  /** The contest a share link pointed at, once it is on their list; 'missing' if the link is dead. */
  const [invited, setInvited] = useState<string | null>(null);
  // A group's QR code: signing in puts them in that group.
  const group = new URLSearchParams(window.location.search).get('group');
  const [joinedGroup, setJoinedGroup] = useState<string | null>(null);
  useEffect(() => {
    if (!identity || !ready || !group) return;
    let cancelled = false;
    void (async () => {
      const key = keyFor(identity.firstName, identity.lastName);
      // Their name may take a moment to reach the directory after signing in.
      for (let attempt = 0; attempt < 4 && !cancelled; attempt += 1) {
        const pool = await joinGroupByCode(group, key).catch(() => null);
        if (pool === 'bad-code') break;
        if (pool) {
          if (!cancelled) setJoinedGroup(pool.name);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      if (!cancelled) setJoinedGroup('missing');
    })();
    return () => {
      cancelled = true;
    };
  }, [identity, ready, group]);

  // Signed in with a share link: put this name on the contest's invite list.
  useEffect(() => {
    if (!identity || !ready || !code) return;
    let cancelled = false;
    void (async () => {
      const contest = await findContestByJoinCode(code).catch(() => null);
      if (cancelled) return;
      if (!contest) {
        setInvited('missing');
        return;
      }
      const key = keyFor(identity.firstName, identity.lastName);
      // Said at once: the saves below queue on the phone and go through on
      // their own, so a slow connection never leaves this screen spinning.
      setInvited(contest.name);
      if (!(contest.inviteKeys ?? []).includes(key)) {
        void addInvites(contest.id, [
          { key, firstName: identity.firstName, lastName: identity.lastName, displayName: identity.displayName },
        ]).catch(() => undefined);
      }
      // The same as joining with the code: it puts them in the contest's group.
      // Nobody in the contest is told anything — that only happens once they
      // submit a lineup.
      void adoptContestGroup({ ...contest, inviteKeys: [...(contest.inviteKeys ?? []), key] }, key);
    })();
    return () => {
      cancelled = true;
    };
  }, [identity, ready, code]);
  useEffect(() => {
    const path = window.location.pathname.slice(base.length - 1) + window.location.search;
    if (path && path !== '/') rememberPendingPath(path);
  }, [base]);

  return (
    <div className="gate">
      <img className="gate__logo" src={`${base}wordmark-white.png`} alt="Jaren's Fantasy Contests" />

      <div className="gate__card">
        {os === 'other' ? (
          <>
            <h1 className="gate__title">Open this on your phone</h1>
            <p className="gate__lead">Jaren's Fantasy Contests is a phone app. Open this page on your phone to install it.</p>
            <div className="gate__url">{window.location.host + base}</div>
          </>
        ) : !identity ? (
          <SignIn invite={Boolean(code || group)} />
        ) : group ? (
          <GroupWelcome name={joinedGroup} os={os} />
        ) : code ? (
          <InviteWaiting name={invited} os={os} />
        ) : wasJustInstalled() ? (
          <>
            <h1 className="gate__title">Installed</h1>
            <p className="gate__lead">Open Jaren's Fantasy Contests from your Home Screen to start playing.</p>
          </>
        ) : (
          <>
            <h1 className="gate__title">Add it to your Home Screen</h1>
            <p className="gate__lead">This app only runs from your Home Screen. It takes a few seconds.</p>

            <InstallSteps os={os} />
          </>
        )}

        {identity && os !== 'other' && !code && !group ? (
          <div className="gate__code">
            <div className="gate__code-label">Signed in as {identity.displayName}</div>
            <div className="gate__code-hint">
              Open the app and enter the same name to pick up where you left off.
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Someone followed a share link. Most already have the app and simply opened a
 * text, which lands in the browser: the contest is on their list now, so the
 * one thing to say is "open the app". Installing is the fallback.
 */
/** Signed in from a group's QR code: they are in, now get the app. */
function GroupWelcome({ name, os }: { name: string | null; os: Platform }) {
  if (name === 'missing') {
    return (
      <>
        <h1 className="gate__title">That QR code doesn't work</h1>
        <p className="gate__lead">Ask Jaren for a new one.</p>
      </>
    );
  }
  return (
    <>
      <h1 className="gate__title">{name ? `You're in ${name}` : 'Adding you to the group…'}</h1>
      {name ? (
        <>
          <p className="gate__lead">
            Open <strong>Jaren's Fantasy Contests</strong> from your Home Screen and sign in with the same name. Your
            group's contests will be there.
          </p>
          <div className="gate__divider">Don't have the app yet?</div>
          <InstallSteps os={os} />
        </>
      ) : (
        <p className="gate__lead">One moment.</p>
      )}
    </>
  );
}

function InviteWaiting({ name, os }: { name: string | null; os: Platform }) {
  if (name === 'missing') {
    return (
      <>
        <h1 className="gate__title">That link has expired</h1>
        <p className="gate__lead">The contest was deleted or the code is wrong. Ask whoever sent it for a new link.</p>
      </>
    );
  }
  return (
    <>
      <h1 className="gate__title">{name ? `${name} is waiting for you` : 'Adding the contest to your list…'}</h1>
      {name ? (
        <>
          <p className="gate__lead">
            It's in your <strong>Upcoming</strong> contests. Open <strong>Jaren's Fantasy Contests</strong> from your
            Home Screen to build your lineup.
          </p>
          <div className="gate__divider">Don't have the app yet?</div>
          <InstallSteps os={os} />
          <p className="gate__note">Sign in with the same name in the app and the contest will be there.</p>
        </>
      ) : (
        <p className="gate__lead">One moment.</p>
      )}
    </>
  );
}

function InstallSteps({ os }: { os: Platform }) {
  return (
    <>
            {os === 'android' && canOfferInstall() ? (
              <button type="button" className="btn btn--primary btn--block gate__install" onClick={() => void offerInstall()}>
                Install app
              </button>
            ) : (
              <ol className="gate__steps">
                {os === 'ios' && safariVersion() >= 26 ? (
                  <>
                    {/* iOS 26 tucks Share behind the menu button by the address. */}
                    <li>
                      Tap the <strong>☰</strong> or <strong>•••</strong> button next to the web address.
                    </li>
                    <li>
                      Tap <strong>Share</strong> <ShareIcon />.
                    </li>
                    <li>
                      Scroll down and tap <strong>Add to Home Screen</strong> (tap <strong>View More</strong> if you
                      don't see it).
                    </li>
                    <li>
                      Leave <strong>Open as Web App</strong> on, tap <strong>Add</strong>, then open the app from your
                      Home Screen.
                    </li>
                  </>
                ) : os === 'ios' ? (
                  <>
                    <li>
                      Tap <strong>Share</strong> <ShareIcon /> at the bottom of Safari.
                    </li>
                    <li>
                      Scroll down and tap <strong>Add to Home Screen</strong>.
                    </li>
                    <li>
                      Tap <strong>Add</strong>, then open the app from your Home Screen.
                    </li>
                  </>
                ) : (
                  <>
                    <li>
                      Tap the <strong>⋮</strong> menu at the top right of Chrome.
                    </li>
                    <li>
                      Tap <strong>Install app</strong> (or <strong>Add to Home screen</strong>).
                    </li>
                    <li>Open the app from your Home Screen.</li>
                  </>
                )}
              </ol>
            )}
    </>
  );
}

/** Name first, so everything this link was for can be tied to them. */
function SignIn({ invite }: { invite: boolean }) {
  const { saveName } = useSession();
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const ok = firstName.trim().length > 0 && lastName.trim().length > 0;
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (ok) saveName(firstName, lastName);
      }}
    >
      <h1 className="gate__title">Sign in</h1>
      <p className="gate__lead">
        {invite
          ? "Enter your first and last name to get your invite. If you already have the app, use the same name you use there."
          : 'Enter your first and last name. Use the same name in the app.'}
      </p>
      <input
        className="input"
        placeholder="First name"
        aria-label="First name"
        autoComplete="given-name"
        maxLength={30}
        value={firstName}
        onChange={(event) => setFirstName(event.target.value)}
      />
      <input
        className="input"
        placeholder="Last name"
        aria-label="Last name"
        autoComplete="family-name"
        maxLength={30}
        value={lastName}
        onChange={(event) => setLastName(event.target.value)}
      />
      <button type="submit" className="btn btn--primary btn--block" disabled={!ok}>
        Continue
      </button>
    </form>
  );
}

function ShareIcon() {
  return (
    <svg className="gate__share" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-label="Share icon">
      <path d="M12 3v12M8 7l4-4 4 4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1" strokeLinecap="round" />
    </svg>
  );
}
