import { useEffect, useState } from 'react';
import { listenPeople } from '../lib/people';
import { useSession } from '../state/SessionContext';
import { VenmoUsername } from './VenmoUsername';

/**
 * In a Venmo contest, before anyone pays: don't pay now, pay the winner once
 * it's over. And a place to put your own Venmo, in case you win.
 */
export function VenmoNote({ betting }: { betting: boolean | null }) {
  const { personKey } = useSession();
  const [mine, setMine] = useState('');
  useEffect(
    () => (personKey ? listenPeople((people) => setMine(people[personKey]?.venmo ?? ''), () => undefined) : undefined),
    [personKey],
  );
  return (
    <div className="venmo-note">
      <p className="tiny" style={{ margin: 0 }}>
        <strong>Paid with Venmo.</strong> Don't pay anyone now. When the contest ends, everyone who was in pays the
        winner from <strong>Bank</strong>, which opens Venmo with the amount filled in. If the winner hasn't added
        their Venmo, settle up with them outside the app.
      </p>
      {betting !== false && personKey ? (
        mine ? (
          <p className="tiny faint" style={{ margin: 0 }}>
            If you win, you'll be paid at @{mine}. Change it in Profile.
          </p>
        ) : (
          <>
            <p className="tiny faint" style={{ margin: 0 }}>Add your Venmo so you can be paid if you win:</p>
            <VenmoUsername personKey={personKey} current={mine} compact />
          </>
        )
      ) : null}
    </div>
  );
}
