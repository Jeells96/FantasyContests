import { useCallback, useEffect, useState } from 'react';
import { deviceId } from '../lib/identity';
import { isSubscribed, pushSupport, sendTestToSelf, subscribe, unsubscribe } from '../lib/push/notify';

/**
 * The invite-alerts switch, as a settings row.
 *
 * On an iPhone the site has to be on the Home Screen before it can be told
 * anything — Apple's rule — so in that case the row says how, rather than
 * offering a switch that cannot work.
 */
export function NotifyToggle({ personKey }: { personKey: string }) {
  const [support, setSupport] = useState(() => pushSupport());
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void isSubscribed().then((value) => {
      if (live) setOn(value);
    });
    return () => {
      live = false;
    };
  }, []);

  const toggle = useCallback(async () => {
    if (!personKey) return;
    setBusy(true);
    setNote(null);
    try {
      if (on) {
        await unsubscribe({ personKey, deviceId: deviceId() });
        setOn(false);
      } else {
        const result = await subscribe({ personKey, deviceId: deviceId() });
        setSupport(pushSupport());
        if (!result.ok) {
          setNote(result.reason ?? 'Could not turn notifications on.');
        } else {
          setOn(true);
          const queued = await sendTestToSelf(personKey);
          setNote(queued ? 'A test notification is on its way.' : null);
        }
      }
    } finally {
      setBusy(false);
    }
  }, [personKey, on]);

  if (support.state === 'unsupported') {
    return (
      <div className="settings__row">
        <span className="settings__text">
          Invite alerts
          <span className="settings__sub">Not available in this browser.</span>
        </span>
      </div>
    );
  }

  if (support.state !== 'ready') {
    return (
      <div className="settings__row">
        <span className="settings__text">
          Invite alerts
          <span className="settings__sub">{support.reason}</span>
        </span>
      </div>
    );
  }

  return (
    <label className="settings__row">
      <span className="settings__text">
        Invite alerts
        <span className="settings__sub">{note ?? 'Get notified when someone invites you to a contest.'}</span>
      </span>
      <span className="toggle">
        <input
          type="checkbox"
          checked={on}
          disabled={busy}
          onChange={() => void toggle()}
          aria-label="Invite alerts"
        />
      </span>
    </label>
  );
}
