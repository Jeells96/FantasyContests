import { useEffect, useState } from 'react';
import { VenmoUsername } from '../components/VenmoUsername';
import { listenPeople, type Person } from '../lib/people';
import { openVenmo } from '../lib/venmo';
import { PaidToggle } from '../components/PaidToggle';
import { useBank } from '../hooks/useBank';
import { askToBeCheckedOff, markPaid, remindToPay } from '../lib/bank';
import { formatWager, whenSaid } from '../lib/engine/wager';
import type { Debt } from '../lib/engine/settlement';
import { useSession } from '../state/SessionContext';

/**
 * Who owes you, and who you owe.
 *
 * A debt stays here until the person owed ticks it off. The person owed can
 * nudge whoever has not paid; whoever has paid can ask to be ticked off. Both
 * go straight to the other person as a notification. No money moves here.
 */
export function BankPage() {
  const { uid, personKey, identity } = useSession();
  const { contests, owedToMe, iOwe } = useBank(uid, personKey);
  const [sent, setSent] = useState<Set<string>>(new Set());
  const myName = identity?.displayName ?? 'Someone';
  const idOf = (debt: Debt) => `${debt.contestId}:${debt.other.uid}`;
  const markSent = (debt: Debt) => setSent((current) => new Set(current).add(idOf(debt)));
  // When they said they paid, shown as soon as they tap rather than after the save comes back.
  const [claimed, setClaimed] = useState<Record<string, string>>({});
  // Venmo usernames, kept live so one saved here shows straight away.
  const [people, setPeople] = useState<Record<string, Person>>({});
  useEffect(() => listenPeople(setPeople, () => undefined), []);
  const venmoContest = (debt: Debt) => contests.find((c) => c.id === debt.contestId)?.venmo === true;
  const myVenmo = people[personKey]?.venmo ?? '';
  // Owed money in a Venmo contest with no username to send it to: ask for one.
  const needMyVenmo = !myVenmo && owedToMe.some((debt) => !debt.paid && venmoContest(debt));

  const owedTotal = owedToMe.filter((d) => !d.paid).reduce((sum, d) => sum + d.amount, 0);
  const oweTotal = iOwe.filter((d) => !d.paid).reduce((sum, d) => sum + d.amount, 0);
  // Unpaid first, newest first within each.
  const order = (list: Debt[]) => [...list].sort((a, b) => Number(a.paid) - Number(b.paid) || b.at.localeCompare(a.at));

  return (
    <main className="page">
      <h1 className="contest-title">Bank</h1>

      <div className="bank-summary">
        <div className="bank-summary__cell">
          <span className="bank-summary__label">Owed to you</span>
          <span className="bank-summary__amount bank-summary__amount--in num">{formatWager(owedTotal)}</span>
        </div>
        <div className="bank-summary__cell">
          <span className="bank-summary__label">You owe</span>
          <span className="bank-summary__amount bank-summary__amount--out num">{formatWager(oweTotal)}</span>
        </div>
      </div>

      <div className="settings-label">Owed to you</div>
      {needMyVenmo && personKey ? (
        <div className="card" style={{ marginBottom: 10 }}>
          <div className="bank-row__name" style={{ marginBottom: 6 }}>Add your Venmo so they can pay you</div>
          <VenmoUsername personKey={personKey} current={myVenmo} compact />
        </div>
      ) : null}
      <div className="settings">
        {owedToMe.length === 0 ? (
          <div className="settings__row">
            <span className="settings__text settings__sub" style={{ marginTop: 0 }}>
              Nobody owes you anything.
            </span>
          </div>
        ) : (
          order(owedToMe).map((debt) => {
            const contest = contests.find((c) => c.id === debt.contestId);
            return (
              <div className={`settings__row bank-row${debt.paid ? ' bank-row--paid' : ''}`} key={idOf(debt)}>
                <span className="settings__text">
                  <span className="bank-row__name">{debt.other.name}</span>
                  <span className="settings__sub bank-row__contest">{debt.contestName}</span>
                  {debt.claimedAt && !debt.paid ? (
                    <span className="bank-row__claim">Said they paid · {whenSaid(debt.claimedAt)}</span>
                  ) : null}
                  {!debt.paid ? (
                    <button
                      type="button"
                      className="bank-row__action"
                      disabled={sent.has(idOf(debt))}
                      onClick={() => {
                        markSent(debt);
                        void remindToPay(debt, myName, venmoContest(debt));
                      }}
                    >
                      {sent.has(idOf(debt)) ? 'Reminder sent' : 'Send a reminder'}
                    </button>
                  ) : null}
                </span>
                <span className="bank-row__side">
                  <span className="bank-row__amount num">{formatWager(debt.amount)}</span>
                  <PaidToggle
                    paid={debt.paid}
                    onChange={(paid) => {
                      if (contest) void markPaid(contest, debt.other.uid, paid, myName);
                    }}
                  />
                </span>
              </div>
            );
          })
        )}
      </div>

      <div className="settings-label">You owe</div>
      <div className="settings">
        {iOwe.length === 0 ? (
          <div className="settings__row">
            <span className="settings__text settings__sub" style={{ marginTop: 0 }}>
              You don't owe anyone.
            </span>
          </div>
        ) : (
          order(iOwe).map((debt) => (
            <div className={`settings__row bank-row${debt.paid ? ' bank-row--paid' : ''}`} key={idOf(debt)}>
              <span className="settings__text">
                <span className="bank-row__name">{debt.other.name}</span>
                <span className="settings__sub bank-row__contest">{debt.contestName}</span>
                {debt.paid ? (
                  <span className="settings__sub">They checked you off.</span>
                ) : (
                  <>
                    <span className="settings__sub">Until {debt.other.name.split(' ')[0]} checks you off.</span>
                    {venmoContest(debt) ? (
                      people[debt.other.key]?.venmo ? (
                        <button
                          type="button"
                          className="btn btn--sm venmo-pay"
                          onClick={() =>
                            openVenmo(
                              people[debt.other.key]?.venmo ?? '',
                              debt.amount,
                              `${debt.contestName} · Jaren's Fantasy Contests`,
                            )
                          }
                        >
                          Pay {formatWager(debt.amount)} with Venmo
                        </button>
                      ) : (
                        <span className="settings__sub">
                          {debt.other.name.split(' ')[0]} hasn't added a Venmo username, so pay them outside the app.
                        </span>
                      )
                    ) : null}
                    {debt.claimedAt || claimed[idOf(debt)] ? (
                      <span className="bank-row__claim">
                        You said you paid · {whenSaid(debt.claimedAt ?? claimed[idOf(debt)])}
                      </span>
                    ) : null}
                    {sent.has(idOf(debt)) ? (
                      <span className="bank-row__sent">{debt.other.name.split(' ')[0]} was notified</span>
                    ) : (
                      <button
                        type="button"
                        className="bank-row__action"
                        onClick={() => {
                          const id = idOf(debt);
                          markSent(debt);
                          setClaimed((current) => ({ ...current, [id]: current[id] ?? new Date().toISOString() }));
                          void askToBeCheckedOff(debt, myName, uid).then((at) =>
                            setClaimed((current) => ({ ...current, [id]: at })),
                          );
                        }}
                      >
                        {debt.claimedAt ? 'Ask again to be checked off' : 'I paid — ask to be checked off'}
                      </button>
                    )}
                  </>
                )}
              </span>
              <span className="bank-row__side">
                <span className="bank-row__amount num">{formatWager(debt.amount)}</span>
                {debt.paid ? <span className="bank-row__paid">Paid ✓</span> : null}
              </span>
            </div>
          ))
        )}
      </div>

      <p className="tiny faint" style={{ marginTop: 14 }}>
        No money moves through the app. This only keeps track of who has paid whom.
      </p>
    </main>
  );
}

