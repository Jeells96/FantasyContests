import { useEffect, useState } from 'react';
import {
  canOfferInstall,
  offerInstall,
  onInstallChange,
  platform,
  rememberPendingPath,
  wasJustInstalled,
} from '../lib/install';

/**
 * What a browser tab sees instead of the app.
 *
 * The site only runs from the Home Screen, so this is the whole page until it
 * is opened that way: one screen, the steps for this phone, and — when a share
 * link brought them here — the contest code to type in once they are inside.
 */
export function InstallGate() {
  const base = import.meta.env.BASE_URL || '/';
  const os = platform();
  const [, setTick] = useState(0);
  useEffect(() => onInstallChange(() => setTick((n) => n + 1)), []);

  // A share link carries the contest code; keep it so it survives installing.
  const code = new URLSearchParams(window.location.search).get('j');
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

        {code && os !== 'other' ? (
          <div className="gate__code">
            <div className="gate__code-label">Your contest code</div>
            <div className="gate__code-digits num">{code}</div>
            <div className="gate__code-hint">Enter it on the Contests screen once the app is open.</div>
          </div>
        ) : null}
      </div>
    </div>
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
