/**
 * Who may be invited, and what a late joiner is caught up on.
 *
 *   npm run check:invites
 */
import { inviteAllowed, recipientsFor } from '../src/lib/push/policy';
import { catchUpNewMember, type CatchUpDeps } from '../src/lib/catchUp';
import type { Person } from '../src/lib/people';
import type { Contest, ContestInvite } from '../src/types';
import { planInbox, readInbox, type InboxItem } from '../src/lib/push/inboxPlan';

let pass = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail?: string): void {
  if (condition) pass += 1;
  else failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
}

/* ------------------------------------------------------------------ policy -- */
const people = {
  jaren: { pools: ['family'] },
  jacob: { pools: ['family'] },
  morgan: { pools: ['family', 'work'] },
  pat: { pools: ['work'] },
  newbie: { pools: [] },
};
const prefs = { jacob: { muted: { morgan: true } } };

check('group-mates can invite each other', inviteAllowed(people, prefs, 'jaren', 'jacob'));
check('different groups cannot', !inviteAllowed(people, prefs, 'jaren', 'pat'));
check('someone in two groups reaches both', inviteAllowed(people, prefs, 'morgan', 'pat') && inviteAllowed(people, prefs, 'morgan', 'jaren'));
check('nobody outside a group gets invites', !inviteAllowed(people, prefs, 'jaren', 'newbie'));
check('nobody outside a group sends invites', !inviteAllowed(people, prefs, 'newbie', 'jaren'));
check('a muted sender is held back', !inviteAllowed(people, prefs, 'morgan', 'jacob'));
check('muting is one-way', inviteAllowed(people, prefs, 'jacob', 'morgan'));
check('everyone else still hears from them', inviteAllowed(people, prefs, 'morgan', 'jaren'));
check('an invite with no sender goes nowhere', !inviteAllowed(people, prefs, undefined, 'jacob'));
check('an unknown person is not in a group', !inviteAllowed(people, prefs, 'jaren', 'stranger'));
check(
  'owner messages are not filtered',
  JSON.stringify(recipientsFor('admin', people, prefs, undefined, ['jaren'])) === '["jaren"]',
);
check(
  'a test to yourself is not filtered, even outside a group',
  JSON.stringify(recipientsFor('test', people, prefs, undefined, ['newbie'])) === '["newbie"]',
);
check(
  'an invite list is trimmed to who may receive it',
  JSON.stringify(recipientsFor('invite', people, prefs, 'morgan', ['jacob', 'jaren', 'pat', 'newbie'])) ===
    '["jaren","pat"]',
);

/* ---------------------------------------------------------------- catch-up -- */
function person(key: string, uid: string, pools: string[], devices: string[] = []): Person {
  const [first, last] = key.split('-');
  return {
    key,
    uid,
    deviceIds: [uid, ...devices],
    firstName: first,
    lastName: last,
    displayName: `${first} ${last}`,
    pools,
  } as Person;
}
const future = new Date(Date.now() + 6 * 3600_000).toISOString();
const past = new Date(Date.now() - 6 * 3600_000).toISOString();
function contest(id: string, ownerId: string, ownerName: string, lockTime: string, extra: Partial<Contest> = {}): Contest {
  return {
    id,
    name: `Contest ${id}`,
    ownerId,
    ownerName,
    lockTime,
    lastGameStart: lockTime,
    status: 'open',
    games: [{ id: 'g', sport: 'nfl', startTime: lockTime, state: 'pre' }],
    invites: [],
    inviteKeys: [],
    poolIds: [],
    members: [ownerId],
    ...extra,
  } as unknown as Contest;
}

void (async () => {
  const jaren = person('jaren-eells', 'u-jaren', ['family']);
  const jacob = person('jacob-white', 'u-jacob', ['family']);
  const sam = person('sam-new', 'u-sam', [], ['d-sam-phone']);
  const directory = { [jaren.key]: jaren, [jacob.key]: jacob, [sam.key]: sam };

  const groupContests = [
    contest('open-by-jacob', 'u-jacob', 'Jacob White', future, { poolIds: ['family'], inviteKeys: ['jaren-eells'] }),
    contest('locked-by-jaren', 'u-jaren', 'Jaren Eells', past, { poolIds: ['family'] }),
    contest('already-invited', 'u-jaren', 'Jaren Eells', future, { poolIds: ['family'], inviteKeys: ['sam-new'] }),
  ];
  const samsOwn = [
    contest('sams-open', 'd-sam-phone', 'Sam New', future),
    contest('sams-locked', 'u-sam', 'Sam New', past),
  ];

  const added: { id: string; keys: string[]; pool?: string }[] = [];
  const sent: { to: string[]; from?: string; body: string }[] = [];
  let ownerIdsAsked: string[] = [];
  const deps: CatchUpDeps = {
    getGroupContests: async (pool) => (pool === 'family' ? groupContests : []),
    getContestsOwnedBy: async (ids) => {
      ownerIdsAsked = ids;
      return samsOwn.filter((c) => ids.includes(c.ownerId));
    },
    addInvites: async (id: string, invites: ContestInvite[], pool?: string) => {
      added.push({ id, keys: invites.map((i) => i.key), pool });
    },
    notifyPeople: async (to, message, meta) => {
      sent.push({ to, from: meta?.from, body: message.body });
      return true;
    },
  };

  const samAssigned = { ...sam, pools: ['family'] };
  const result = await catchUpNewMember(samAssigned, 'family', { ...directory, [sam.key]: samAssigned }, deps);

  check('received: one open invite they missed', result.received === 1, JSON.stringify(result));
  check(
    'it is the open one, not the locked one or one already sent',
    added.some((a) => a.id === 'open-by-jacob' && a.keys.join() === 'sam-new') &&
      !added.some((a) => a.id === 'locked-by-jaren') &&
      !added.some((a) => a.id === 'already-invited'),
    JSON.stringify(added),
  );
  check(
    'the missed invite is from the contest owner, by their key',
    sent.some((s) => s.to.join() === 'sam-new' && s.from === 'jacob-white' && s.body.includes('Jacob White')),
    JSON.stringify(sent),
  );
  check('their devices count as theirs', ownerIdsAsked.includes('d-sam-phone') && ownerIdsAsked.includes('u-sam'));
  check('sent: their open contest goes to the group', result.sent === 1);
  const own = added.find((a) => a.id === 'sams-open');
  check(
    'their contest gains the group and its members',
    Boolean(own && own.pool === 'family' && own.keys.sort().join() === 'jacob-white,jaren-eells'),
    JSON.stringify(own),
  );
  check(
    'and the members are told, from them',
    sent.some((s) => s.from === 'sam-new' && s.to.sort().join() === 'jacob-white,jaren-eells'),
  );
  check('a locked contest of theirs is left alone', !added.some((a) => a.id === 'sams-locked'));
  check('they are never invited to their own contest', !added.some((a) => a.id === 'sams-open' && a.keys.includes('sam-new')));

  // Running it again finds nothing new to say.
  groupContests[0] = { ...groupContests[0], inviteKeys: ['jaren-eells', 'sam-new'] };
  samsOwn[0] = { ...samsOwn[0], poolIds: ['family'], inviteKeys: ['jaren-eells', 'jacob-white'] };
  sent.length = 0;
  const again = await catchUpNewMember(samAssigned, 'family', { ...directory, [sam.key]: samAssigned }, deps);
  check('a second run sends nothing twice', again.received === 0 && again.sent === 0 && sent.length === 0, JSON.stringify(again));

  /* ------------------------------------------------------------- history -- */
  const at = (minutes: number) => new Date(Date.UTC(2026, 11, 20, 18, minutes)).toISOString();
  const note = (id: string, minutes: number, tag?: string): InboxItem => ({
    id, title: `t${id}`, body: `b${id}`, kind: 'admin', at: at(minutes), ...(tag ? { tag } : {}),
  });

  const first = planInbox({}, [note('a', 1)]);
  check('a notification is recorded', Object.keys(first.set).join() === 'a' && first.remove.length === 0);

  const collapse = planInbox({ a: note('a', 1, 'new-player-x') }, [note('b', 2, 'new-player-x'), note('c', 3, 'new-player-x')]);
  check(
    'repeats with one tag become one entry, the newest',
    Object.keys(collapse.set).join() === 'c' && collapse.remove.sort().join() === 'a,b',
    JSON.stringify(collapse),
  );

  const retry = planInbox({ a: note('a', 1) }, [note('a', 1)]);
  check('a retried notification is recorded once', Object.keys(retry.set).join() === 'a' && retry.remove.length === 0);

  const full = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`o${i}`, note(`o${i}`, i)]));
  const capped = planInbox(full, [note('new', 59)]);
  check('history keeps the newest 50', capped.remove.join() === 'o0' && Boolean(capped.set.new), JSON.stringify(capped.remove));

  const different = planInbox({ a: note('a', 1, 'invite-1') }, [note('b', 2, 'invite-2')]);
  check('different tags are kept apart', different.remove.length === 0);

  const items = { a: note('a', 1), b: note('b', 5), c: note('c', 9) };
  check('everything is unread before the first look', readInbox(items, null).unread === 3);
  check('only what arrived after the last look is unread', readInbox(items, at(5)).unread === 1);
  check('newest first', readInbox(items, null).items.map((i) => i.id).join() === 'c,b,a');

  console.log(`\n${pass} checks passed`);
  if (failures.length > 0) {
    console.error(`${failures.length} FAILED:`);
    for (const failure of failures) console.error(`  ✗ ${failure}`);
    process.exit(1);
  }
  console.log('invite checks OK');
})();
