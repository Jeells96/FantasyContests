import { useEffect, useMemo, useState } from 'react';
import { listenSettledContests } from '../lib/db';
import { debtsFor, outstanding, type Debt } from '../lib/engine/settlement';
import type { Contest } from '../types';

export interface Bank {
  contests: Contest[];
  owedToMe: Debt[];
  iOwe: Debt[];
  /** Unpaid either way: what the green dot shows. */
  open: number;
}

/** Everything owed to this person and by them, kept current. */
export function useBank(uid: string, personKey: string): Bank {
  const [contests, setContests] = useState<Contest[]>([]);
  useEffect(() => {
    if (!personKey) return undefined;
    return listenSettledContests(personKey, setContests);
  }, [personKey]);
  return useMemo(() => {
    const debts = debtsFor(contests, uid, personKey);
    return { contests, ...debts, open: outstanding(debts) };
  }, [contests, uid, personKey]);
}
