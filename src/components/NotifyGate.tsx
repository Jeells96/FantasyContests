import { useCallback, useEffect, useState } from 'react';
import { deviceId } from '../lib/identity';
import { platform } from '../lib/install';
import { ensureSubscribed, pushSupport, subscribe } from '../lib/push/notify';

export type NotifyState = 'checking' | 'ok' | 'ask' | 'denied' | 'unsupported' | 'error';

/**
 * Whether this phone has notifications on, and a way to turn them on.
 *
 * The app needs them: invites, lines, swaps and results all arrive that way.
 * When permission is already granted the subscription is (re)saved quietly;
 * otherwise the person is asked, from a tap, which is the only way a phone
 * will show its own permission dialog. Checked again whenever the app comes
 * back to the front, so turning them on in Settings takes effect at once.
 */
export function useNotifyGate(personKey: string, enabled: boolean) {
  const [state, setState] = useState<NotifyState>('checking');
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    if (!enabled || !personKey) return;
    // Automated test browsers cannot grant notifications; real phones never set this.
    if (navigator.webdriver) {
      setState('ok');
      return;
    }
    const support = pushSupport();
    if (support.state === 'unsupported' || support.state === 'needs-install') {
      setState('unsupported');
      return;
    }
    if (support.state === 'denied') {
      setState('denied');
      return;
    }
    if (Notification.permission !== 'granted') {
      setState('ask');
      return;
    }
    // Allowed already: make sure this phone is on the list to be sent to,
    // without asking again (only a tap can ask).
    const result = await ensureSubscribed({ personKey, deviceId: deviceId() });
    if (result.ok) setState('ok');
    else {
      setError(result.reason ?? null);
      setState('error');
    }
  }, [enabled, personKey]);

  useEffect(() => {
    void check();
  }, [check]);

  // Back from Settings, or switched off there: look again.
  useEffect(() => {
    const again = () => {
      if (document.visibilityState !== 'visible') return;
      if (state === 'ok' && !navigator.webdriver && 'Notification' in window && Notification.permission === 'granted') return;
      void check();
    };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [check, state]);

  const turnOn = useCallback(async () => {
    setError(null);
    const result = await subscribe({ personKey, deviceId: deviceId() });
    if (result.ok) {
      setState('ok');
      return;
    }
    if (pushSupport().state === 'denied' || ('Notification' in window && Notification.permission === 'denied')) {
      setState('denied');
      return;
    }
    setError(result.reason ?? 'Could not turn notifications on.');
    setState('error');
  }, [personKey]);

  return { state, error, turnOn, recheck: check };
}

/** The full screen shown until notifications are on. */
export function NotifyGate({
  state,
  error,
  onTurnOn,
  onRecheck,
}: {
  state: NotifyState;
  error: string | null;
  onTurnOn: () => Promise<void>;
  onRecheck: () => Promise<void> | void;
}) {
  const base = import.meta.env.BASE_URL || '/';
  const os = platform();
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void> | void) => {
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="gate">
      <img className="gate__logo" src={`${base}wordmark-white.png`} alt="Jaren's Fantasy Contests" />
      <div className="gate__card">
        {state === 'unsupported' ? (
          <>
            <h1 className="gate__title">This phone can't get notifications</h1>
            <p className="gate__lead">
              The app needs notifications to work.
              {os === 'ios'
                ? ' Update your iPhone to iOS 16.4 or newer (Settings → General → Software Update), then open the app again.'
                : ' Open it in Chrome, install it from there, and open it from your Home Screen.'}
            </p>
          </>
        ) : state === 'denied' ? (
          <>
            <h1 className="gate__title">Notifications are turned off</h1>
            <p className="gate__lead">The app needs them to work. Turn them back on:</p>
            <ol className="gate__steps">
              {os === 'ios' ? (
                <>
                  <li>
                    Open <strong>Settings</strong> and tap <strong>Notifications</strong>.
                  </li>
                  <li>
                    Tap <strong>Jaren's Fantasy Contests</strong>.
                  </li>
                  <li>
                    Turn on <strong>Allow Notifications</strong>, then come back here.
                  </li>
                </>
              ) : (
                <>
                  <li>
                    Press and hold the app icon, then tap <strong>App info</strong>.
                  </li>
                  <li>
                    Tap <strong>Notifications</strong> and turn them on.
                  </li>
                  <li>Come back here.</li>
                </>
              )}
            </ol>
            <button
              type="button"
              className="btn btn--primary btn--block gate__install"
              style={{ marginTop: 14 }}
              disabled={busy}
              onClick={() => void run(onRecheck)}
            >
              {busy ? <span className="spinner" /> : "I've turned them on"}
            </button>
          </>
        ) : (
          <>
            <h1 className="gate__title">Turn on notifications</h1>
            <p className="gate__lead">
              The app needs them to work. It's how you hear about invites, game lines, injured players and results.
            </p>
            {state === 'error' && error ? <p className="gate__note">{error}</p> : null}
            <button
              type="button"
              className="btn btn--primary btn--block gate__install"
              disabled={busy || state === 'checking'}
              onClick={() => void run(onTurnOn)}
            >
              {busy ? <span className="spinner" /> : state === 'error' ? 'Try again' : 'Turn on notifications'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
