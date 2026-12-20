import { useEffect, useState } from 'react';
import { deviceId } from '../lib/identity';
import { isSubscribed, pushSupport, subscribe } from '../lib/push/notify';
import { Banner, Sheet } from './ui';

const ASKED_KEY = 'fantasycontests.notifyAsked.v1';

function alreadyAsked(): boolean {
  try {
    return localStorage.getItem(ASKED_KEY) === '1';
  } catch {
    return true;
  }
}

function markAsked(): void {
  try {
    localStorage.setItem(ASKED_KEY, '1');
  } catch {
    // Without storage it may ask again next time; that is the lesser problem.
  }
}

/**
 * Asked once, the first time this installed app is opened with a name: turn
 * notifications on? The phone's own permission dialog only appears from a tap,
 * so this is the tap. "Not now" is remembered; the switch stays in Profile.
 */
export function NotifyPrompt({ personKey }: { personKey: string }) {
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!personKey || alreadyAsked()) return;
    if (pushSupport().state !== 'ready') return;
    let live = true;
    void isSubscribed().then((on) => {
      if (live && !on) setShow(true);
    });
    return () => {
      live = false;
    };
  }, [personKey]);

  if (!show) return null;

  const close = () => {
    markAsked();
    setShow(false);
  };

  return (
    <Sheet title="Turn on notifications?" onClose={close}>
      <p className="muted" style={{ marginTop: 0 }}>
        Get a notification when someone in your group invites you to a contest. You can change this any time in
        Profile.
      </p>
      {error ? <Banner tone="bad">{error}</Banner> : null}
      <div className="stack" style={{ gap: 8 }}>
        <button
          type="button"
          className="btn btn--primary btn--block"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            const result = await subscribe({ personKey, deviceId: deviceId() });
            setBusy(false);
            if (result.ok) close();
            else {
              markAsked();
              setError(result.reason ?? 'Could not turn notifications on.');
            }
          }}
        >
          {busy ? <span className="spinner" /> : 'Turn on'}
        </button>
        <button type="button" className="btn btn--ghost btn--block" onClick={close} disabled={busy}>
          Not now
        </button>
      </div>
    </Sheet>
  );
}
