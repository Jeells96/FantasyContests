/**
 * The "locks soon" reminder: who gets it.
 *
 * Thirty minutes before a contest locks, everyone who is in it or was invited
 * to it, and has not submitted a lineup, is reminded once. Decided here, and
 * run by the notification worker every minute, so it does not depend on
 * anyone having the app open.
 */

export const REMIND_BEFORE_MS = 30 * 60 * 1000;

export interface ReminderContest {
  id: string;
  name: string;
  lockTime: string;
  members?: string[];
  inviteKeys?: string[];
  uninvitedKeys?: string[];
  declinedBy?: string[];
  finalizedAt?: string | null;
  reminderSentAt?: string | null;
}

export interface ReminderPerson {
  uid?: string;
  deviceIds?: string[];
}

/** Whether this contest's reminder is due now and has not gone out. */
export function reminderDue(contest: ReminderContest, now: number): boolean {
  if (contest.reminderSentAt || contest.finalizedAt) return false;
  const lock = Date.parse(contest.lockTime);
  return Number.isFinite(lock) && lock > now && lock - now <= REMIND_BEFORE_MS;
}

/**
 * The people to remind, by key.
 *
 * `submittedUids` are the ids with a submitted entry. A person counts as
 * submitted if any id they play under is among them.
 */
export function reminderTargets(
  contest: ReminderContest,
  people: Record<string, ReminderPerson | null | undefined>,
  submittedUids: Set<string>,
): string[] {
  const idsOf = (key: string) => {
    const person = people[key];
    return [person?.uid, ...(person?.deviceIds ?? [])].filter((id): id is string => Boolean(id));
  };
  const members = new Set(contest.members ?? []);
  const declined = new Set(contest.declinedBy ?? []);
  const left = new Set(contest.uninvitedKeys ?? []);

  const keys = new Set<string>(contest.inviteKeys ?? []);
  for (const [key] of Object.entries(people)) {
    if (idsOf(key).some((id) => members.has(id))) keys.add(key);
  }
  return [...keys]
    .filter((key) => !left.has(key))
    .filter((key) => {
      const ids = idsOf(key);
      // Turned it down, and never joined after all.
      if (ids.some((id) => declined.has(id)) && !ids.some((id) => members.has(id))) return false;
      return !ids.some((id) => submittedUids.has(id));
    })
    .sort();
}

export function reminderMessage(contest: ReminderContest, now: number): { title: string; body: string } {
  const minutes = Math.max(1, Math.round((Date.parse(contest.lockTime) - now) / 60000));
  return {
    title: `Locks in ${minutes} minutes`,
    body: `${contest.name} locks in ${minutes} minutes and you haven't submitted a lineup yet.`,
  };
}
