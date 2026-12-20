import { useCallback, useEffect, useState } from 'react';
import { deviceId } from '../lib/identity';
import { isSubscribed, pushSupport, sendTestToSelf, subscribe, unsubscribe } from '../lib/push/notify';
import { Toast } from './ui';

/**
 * Opting in to being told when somebody invites you to a contest.
 *
 * Deliberately a plain switch with a plain explanation. The interesting case
 * is the iPhone one: Apple only delivers notifications to a site that has been
 * added to the Home Screen, so rather than showing a switch that silently
 * fails, this says what to do about it.
 */
export function NotifyToggle({ personKey }: { personKey: string }) {
  const [support, setSupport] = useState(() => pushSupport());
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ tone: 'ok' | 'bad' | 'warn'; text: string } | null>(null);

  useEffect(() => {
    let live = true;
    void isSubscribed().then((value) => {
      if (live) setOn(value);
    });
    return () => {
      live = false;
    };
  }, []);

  // The toast does not dismiss itself, and a message about a switch should not
  // outlive the moment it was flipped.
  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const toggle = useCallback(async () => {
    if (!personKey) {
      setToast({ tone: 'bad', text: 'Enter your first and last name first, so invites can find you.' });
      return;
    }
    setBusy(true);
    try {
      if (on) {
        await unsubscribe({ personKey, deviceId: deviceId() });
        setOn(false);
        setToast({ tone: 'ok', text: 'Notifications are off on this device.' });
      } else {
        const result = await subscribe({ personKey, deviceId: deviceId() });
        // The state may have changed underneath us — permission can be refused
        // at the OS level without the page ever hearing about it.
        setSupport(pushSupport());
        if (!result.ok) {
          setToast({ tone: 'bad', text: result.reason ?? 'Could not turn notifications on.' });
        } else {
          setOn(true);
          const queued = await sendTestToSelf(personKey);
          // Delivery runs on a timer, so say so rather than promising "now".
          setToast(
            queued
              ? { tone: 'ok', text: 'Notifications are on. A test one will arrive within about 5–15 minutes.' }
              : { tone: 'warn', text: 'Notifications are on, but the test could not be queued. Invites will still notify you.' },
          );
        }
      }
    } finally {
      setBusy(false);
    }
  }, [personKey, on]);

  if (support.state === 'unsupported') return null;

  return (
    <div className="card card--tight">
      <div className="row row--between" style={{ gap: 10 }}>
        <div style={{ minWidth: 0 }}>
          <div className="eyebrow">Invite alerts</div>
          <div className="tiny muted">
            {support.state === 'needs-install'
              ? support.reason
              : support.state === 'denied'
                ? support.reason
                : on
                  ? 'This device will buzz when somebody invites you to a contest.'
                  : 'Get a notification when somebody invites you to a contest. Free, and you can turn it off any time.'}
          </div>
        </div>
        {support.state === 'ready' ? (
          <button
            type="button"
            className={`btn btn--sm notify-btn${on ? '' : ' btn--primary'}`}
            onClick={() => void toggle()}
            disabled={busy}
          >
            {busy ? '…' : on ? 'Turn off' : 'Notify me'}
          </button>
        ) : null}
      </div>
      {toast ? <Toast tone={toast.tone}>{toast.text}</Toast> : null}
    </div>
  );
}
