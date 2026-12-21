import { getStandings } from './db';
import { loadPeople } from './people';
import { notifyPeople } from './push/notify';
import type { Contest } from '../types';

/**
 * Tell everyone already entered that someone new has submitted a lineup.
 *
 * Only on a first submission, never on an edit, and never to the person who
 * submitted. One notification per contest is kept: a newer one replaces it,
 * with the running count.
 */
export async function announceEntry(contest: Contest, myUid: string, myKey: string, myName: string): Promise<void> {
  try {
    const [standings, people] = await Promise.all([getStandings(contest.id), loadPeople()]);
    const entered = new Set(standings.filter((row) => row.submitted).map((row) => row.uid));
    entered.add(myUid);
    const others = Object.values(people)
      .filter((person) => person.key !== myKey)
      .filter((person) => [person.uid, ...person.deviceIds].some((id) => id && entered.has(id) && id !== myUid))
      .map((person) => person.key);
    if (others.length === 0) return;
    const count = entered.size;
    await notifyPeople(
      others,
      {
        title: contest.name,
        body: `${myName} submitted a lineup. ${count} ${count === 1 ? 'entry' : 'entries'} so far.`,
        url: `contest/${contest.id}?go=board`,
        tag: `entry-${contest.id}`,
      },
      { kind: 'entry', from: myKey },
    );
  } catch {
    // The lineup is saved either way; this is only news.
  }
}
