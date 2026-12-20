import { useEffect, useState } from 'react';
import {
  canOfferInstall,
  offerInstall,
  onInstallChange,
  platform,
  rememberPendingPath,
  wasJustInstalled,
} from '../lib/install';
import { addInvites, findContestByJoinCode } from '../lib/db';
import { adoptContestGroup } from '../lib/catchUp';
import { personKey as keyFor } from '../lib/people';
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
  const [invited, setInvited] = useState<string | null>(null);

  // Signed in with a share link: put this name on the contest's invite list.
  useEffect(() => {
    if (!identity || !ready || !code) return;
    let cancelled = false;
    void (async () => {
      const contest = await findContestByJoinCode(code).catch(() => null);
      if (!contest || cancelled) return;
      const key = keyFor(identity.firstName, identity.lastName);
      if (!(contest.inviteKeys ?? []).includes(key)) {
        await addInvites(contest.id, [
          { key, firstName: identity.firstName, lastName: identity.lastName, displayName: identity.displayName },
        ]).catch(() => undefined);
      }
      // The same as joining with the code: it puts them in the contest's group.
      await adoptContestGroup({ ...contest, inviteKeys: [...(contest.inviteKeys ?? []), key] }, key);
      if (!cancelled) setInvited(contest.name);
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
          <SignIn />
        ) : wasJustInstalled() ? (
          <>
            <h1 className="gate__title">Installed</h1>
            <p className="gate__lead">Open Jaren's Fantasy Contests from your Home Screen to start playing.</p>
          </>
        ) : (
          <>
            <h1 className="gate__title">Add it to your Home Screen</h1>
            <p className="gate__lead">This app only runs from your Home Screen. It takes a few seconds.</p>

            {os === 'android' && canOfferInstall() ? (
              <button type="button" className="btn btn--primary btn--block gate__install" onClick={() => void offerInstall()}>
                Install app
              </button>
            ) : (
              <ol className="gate__steps">
                {os === 'ios' ? (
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
        )}

        {identity && os !== 'other' ? (
          <div className="gate__code">
            <div className="gate__code-label">Signed in as {identity.displayName}</div>
            <div className="gate__code-hint">
              {invited
                ? `You're invited to ${invited}. Open the app, enter the same name, and it'll be waiting.`
                : 'Open the app and enter the same name to pick up where you left off.'}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Name first, so everything this link was for can be tied to them. */
function SignIn() {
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
      <p className="gate__lead">Enter your first and last name. Use the same name in the app.</p>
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
