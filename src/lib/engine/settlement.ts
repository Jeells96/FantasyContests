import { displayKey } from '../personKey';
import { formatWager } from './wager';

/**
 * Who won the money, and who owes them.
 *
 * The pot goes to the best finish among the people who put money in, which is
 * not always the contest's winner: someone playing for fun can top the board
 * without being owed a penny. Every place that shows or announces the money —
 * the contest's own card, the results notification, the Bank — uses this one
 * function, so they cannot disagree.
 */
export interface Party {
  uid: string;
  name: string;
  /** Person key, which is how notifications are addressed. */
  key: string;
}

export interface Settlement {
  /** What each person who lost owes the winner. */
  amount: number;
  winner: Party;
  owing: Party[];
  /** Set when the contest's winner was not playing for money. */
  leaderName?: string;
}

interface RankedRow {
  uid: string;
  displayName: string;
}

/** Rows in finishing order; null when fewer than two people were in. */
export function settle(
  rows: RankedRow[],
  wagerIn: (uid: string) => boolean,
  amount: number,
): Settlement | null {
  const betting = rows.filter((row) => wagerIn(row.uid));
  if (betting.length < 2 || !(amount > 0)) return null;
  const party = (row: RankedRow): Party => ({ uid: row.uid, name: row.displayName, key: displayKey(row.displayName) });
  const leader = rows[0];
  return {
    amount,
    winner: party(betting[0]),
    owing: betting.slice(1).map(party),
    ...(leader && leader.uid !== betting[0].uid ? { leaderName: leader.displayName } : {}),
  };
}

/** Everyone involved, for finding a person's contests in the Bank. */
export function settlementKeys(settlement: Settlement): string[] {
  return [...new Set([settlement.winner.key, ...settlement.owing.map((party) => party.key)].filter(Boolean))];
}

/* -------------------------------------------------------------- the Bank -- */

export interface Debt {
  contestId: string;
  contestName: string;
  amount: number;
  /** The other person: who owes you, or who you owe. */
  other: Party;
  paid: boolean;
  /** When the payer first said they had paid, if they have. */
  claimedAt?: string;
  /** When the contest finished, for ordering. */
  at: string;
}

interface SettledContest {
  id: string;
  name: string;
  settlement?: Settlement | null;
  wagerPaid?: string[];
  paidClaims?: Record<string, string>;
  wagerForgiven?: boolean;
  lockTime: string;
  finalizedAt?: string | null;
}

const isMe = (party: Party, uid: string, key: string) => party.uid === uid || (Boolean(key) && party.key === key);

/** Money owed to this person and by them, across every finished contest. */
export function debtsFor(
  contests: SettledContest[],
  uid: string,
  key: string,
): { owedToMe: Debt[]; iOwe: Debt[] } {
  const owedToMe: Debt[] = [];
  const iOwe: Debt[] = [];
  for (const contest of contests) {
    const s = contest.settlement;
    if (!s || contest.wagerForgiven) continue;
    const paid = new Set(contest.wagerPaid ?? []);
    const at = contest.finalizedAt || contest.lockTime;
    if (isMe(s.winner, uid, key)) {
      for (const other of s.owing) {
        owedToMe.push({
          contestId: contest.id,
          contestName: contest.name,
          amount: s.amount,
          other,
          paid: paid.has(other.uid),
          ...(contest.paidClaims?.[other.uid] ? { claimedAt: contest.paidClaims[other.uid] } : {}),
          at,
        });
      }
    } else {
      const me = s.owing.find((party) => isMe(party, uid, key));
      if (me) {
        iOwe.push({
          contestId: contest.id,
          contestName: contest.name,
          amount: s.amount,
          other: s.winner,
          paid: paid.has(me.uid),
          ...(contest.paidClaims?.[me.uid] ? { claimedAt: contest.paidClaims[me.uid] } : {}),
          at,
        });
      }
    }
  }
  const byNewest = (a: Debt, b: Debt) => b.at.localeCompare(a.at);
  return { owedToMe: owedToMe.sort(byNewest), iOwe: iOwe.sort(byNewest) };
}

/** Anything still unpaid either way — what the green dot is for. */
export function outstanding(debts: { owedToMe: Debt[]; iOwe: Debt[] }): number {
  return debts.owedToMe.filter((d) => !d.paid).length + debts.iOwe.filter((d) => !d.paid).length;
}

/* ---------------------------------------------------- the announcement -- */

export interface ResultMessage {
  to: string;
  title: string;
  body: string;
}

/**
 * One message per entrant when a contest is final: who won, and — where money
 * was on it — whether they are owed or owe, and how much.
 */
export function resultMessages(
  contestName: string,
  rows: (RankedRow & { total: number })[],
  settlement: Settlement | null,
): ResultMessage[] {
  const leader = rows[0];
  if (!leader) return [];
  // "Linn P.": short, and still clear when two people share a first name.
  const first = (name: string) => {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    return parts.length < 2 ? name.trim() : `${parts[0]} ${parts[parts.length - 1][0]}.`;
  };
  const pts = leader.total.toFixed(1);
  const out: ResultMessage[] = [];
  for (const row of rows) {
    const key = displayKey(row.displayName);
    if (!key) continue;
    const isLeader = row.uid === leader.uid;
    let body = isLeader ? `You won with ${pts}!` : `${first(leader.displayName)} won with ${pts}.`;
    if (settlement) {
      // The winner was playing for fun: the pot goes to the best finisher in
      // on the money, and the message says so in a few words.
      const satOut = settlement.winner.uid !== leader.uid;
      const potTo = first(settlement.winner.name);
      // "…goes to Jacob W." — the initial's period ends the sentence too.
      const stop = (name: string) => (name.endsWith('.') ? name : `${name}.`);
      const amount = formatWager(settlement.amount);
      const n = settlement.owing.length;
      if (satOut && isLeader) body = `You won with ${pts}! You weren't in, so the pot goes to ${stop(potTo)}`;
      else if (satOut) body = `${first(leader.displayName)} won but wasn't in.`;
      if (settlement.winner.key === key) {
        body += ` You take the pot: ${n} ${n === 1 ? 'owes' : 'owe'} you ${amount}.`;
      } else if (settlement.owing.some((party) => party.key === key)) {
        body += ` You owe ${potTo} ${amount}.`;
      } else if (satOut && !isLeader) {
        body += ` Pot goes to ${stop(potTo)}`;
      }
    }
    out.push({ to: key, title: `${contestName} is final`, body });
  }
  return out;
}
