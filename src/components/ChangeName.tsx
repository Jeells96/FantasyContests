import { useState } from 'react';
import { OWNER_FIRST_NAME } from '../lib/owner';
import { redeemNameCode, requestNameCode } from '../lib/nameCodes';
import { Banner, Sheet } from './ui';

/**
 * Changing the name on this device, which takes a code from the owner.
 * Someone with the admin area unlocked is the owner, and goes straight through.
 */
export function ChangeName({
  personKey,
  displayName,
  isAdmin,
  onConfirmed,
  onClose,
}: {
  personKey: string;
  displayName: string;
  isAdmin: boolean;
  onConfirmed: () => void;
  onClose: () => void;
}) {
  const [requested, setRequested] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (isAdmin) {
    return (
      <Sheet title="Change name" onClose={onClose}>
        <p className="muted" style={{ marginTop: 0 }}>
          This device will forget {displayName} and ask for a name.
        </p>
        <button type="button" className="btn btn--primary btn--block" onClick={onConfirmed}>
          Change name
        </button>
      </Sheet>
    );
  }

  return (
    <Sheet title="Change name" onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>
        {requested
          ? `${OWNER_FIRST_NAME} has been sent a code. Enter it here.`
          : `You'll need a code from ${OWNER_FIRST_NAME}.`}
      </p>

      {requested ? (
        <form
          className="stack"
          onSubmit={async (event) => {
            event.preventDefault();
            if (code.length !== 6 || busy) return;
            setBusy(true);
            setError(null);
            try {
              if (await redeemNameCode(personKey, code)) onConfirmed();
              else setError('That code is wrong or has expired.');
            } catch {
              setError('Could not check the code. Try again.');
            } finally {
              setBusy(false);
            }
          }}
        >
          <input
            className="input input--pin"
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="000000"
            aria-label="Six-digit code"
            autoFocus
          />
          {error ? <Banner tone="bad">{error}</Banner> : null}
          <button type="submit" className="btn btn--primary btn--block" disabled={code.length !== 6 || busy}>
            {busy ? <span className="spinner" /> : 'Confirm'}
          </button>
          <button
            type="button"
            className="linkbtn"
            style={{ alignSelf: 'center' }}
            onClick={() => {
              setCode('');
              setRequested(false);
            }}
          >
            Send a new code
          </button>
        </form>
      ) : (
        <>
          {error ? <Banner tone="bad">{error}</Banner> : null}
          <button
            type="button"
            className="btn btn--primary btn--block"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              const ok = await requestNameCode(personKey, displayName);
              setBusy(false);
              if (ok) setRequested(true);
              else setError('Could not send the request. Try again.');
            }}
          >
            {busy ? <span className="spinner" /> : `Ask ${OWNER_FIRST_NAME} for a code`}
          </button>
        </>
      )}
    </Sheet>
  );
}
