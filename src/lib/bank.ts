import { claimPaid, setWagerPaid } from './db';
import { formatWager } from './engine/wager';
import type { Debt, Settlement } from './engine/settlement';
import { notifyPeople } from './push/notify';

/**
 * The actions behind the Bank. Each writes the record and, where someone else
 * needs to know, tells them directly. No money moves through the app: this is
 * only who has said what.
 */

/** The winner ticks someone off (or undoes it). Ticking tells the payer. */
export async function markPaid(
  contest: { id: string; name: string; settlement?: Settlement | null },
  payerUid: string,
  paid: boolean,
  winnerName: string,
): Promise<void> {
  await setWagerPaid(contest.id, payerUid, paid);
  if (!paid) return;
  const payer = contest.settlement?.owing.find((party) => party.uid === payerUid);
  if (!payer?.key || !contest.settlement) return;
  await notifyPeople(
    [payer.key],
    {
      title: 'Marked as paid',
      body: `${winnerName} checked off your ${formatWager(contest.settlement.amount)} for ${contest.name}.`,
      url: 'me/bank',
      tag: `paid-${contest.id}`,
    },
    { kind: 'payment' },
  );
}

/** The winner nudges someone who still owes them. */
export async function remindToPay(debt: Debt, myName: string, venmo = false): Promise<void> {
  await notifyPeople(
    [debt.other.key],
    {
      title: 'Payment reminder',
      body: `You owe ${myName} ${formatWager(debt.amount)} for ${debt.contestName}.${venmo ? ' Tap to pay with Venmo.' : ''}`,
      url: 'me/bank',
      tag: `remind-${debt.contestId}`,
    },
    { kind: 'payment' },
  );
}

/**
 * Someone who has paid asks the winner to tick them off. The first time is
 * recorded, so the winner can see when they said so.
 */
export async function askToBeCheckedOff(debt: Debt, myName: string, myUid: string): Promise<string> {
  // The first time they say so is kept; asking again returns that time.
  const at = await claimPaid(debt.contestId, myUid).catch(() => debt.claimedAt ?? new Date().toISOString());
  await notifyPeople(
    [debt.other.key],
    {
      title: 'Check off a payment',
      body: `${myName} says they paid you ${formatWager(debt.amount)} for ${debt.contestName}. Check them off in Bank.`,
      url: 'me/bank',
      tag: `paid-claim-${debt.contestId}`,
    },
    { kind: 'payment' },
  ).catch(() => undefined);
  return at;
}
