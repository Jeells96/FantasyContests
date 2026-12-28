import { useEffect, useState } from 'react';
import { cleanVenmo, saveVenmo } from '../lib/venmo';

/** Your Venmo username, so people who owe you can pay with one tap. */
export function VenmoUsername({
  personKey,
  current,
  compact = false,
}: {
  personKey: string;
  current: string;
  compact?: boolean;
}) {
  const [value, setValue] = useState(current);
  const [saved, setSaved] = useState(false);
  useEffect(() => setValue(current), [current]);
  const clean = cleanVenmo(value);
  const changed = clean !== cleanVenmo(current);

  return (
    <form
      className="venmo-name"
      onSubmit={(event) => {
        event.preventDefault();
        if (!changed) return;
        setSaved(true);
        void saveVenmo(personKey, clean).catch(() => setSaved(false));
      }}
    >
      {!compact ? (
        <label htmlFor="venmo" className="venmo-name__label">
          Venmo username
        </label>
      ) : null}
      <div className="venmo-name__row">
        <span className="venmo-name__at">@</span>
        <input
          id="venmo"
          className="input"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="your-venmo"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setSaved(false);
          }}
        />
        <button type="submit" className="btn btn--sm btn--primary" disabled={!changed || clean === ''}>
          Save
        </button>
      </div>
      <span className="tiny faint">
        {saved && !changed ? 'Saved.' : 'People who owe you in a Venmo contest can pay you with one tap.'}
      </span>
    </form>
  );
}
