/**
 * Who may be invited, and what a late joiner is caught up on.
 *
 *   npm run check:invites
 */
import { inviteAllowed, recipientsFor } from '../src/lib/push/policy';
import { catchUpNewMember, type CatchUpDeps } from '../src/lib/catchUp';
import { groupMembers, groupPools, invitedByDefault, subGroupsOf, type Person, type Pool } from '../src/lib/people';
import type { Contest, ContestInvite } from '../src/types';
import { applySubs, inSubWindow, isRuledOut, swapCandidates, swapsOpen } from '../src/lib/engine/substitution';
import { gameForListing, injuriesFromRoster, outMessage, outNoticesDue, rosterOf, teamsToCheck } from '../src/lib/push/outs';
import { joinGroupByCode } from '../src/lib/groupJoin';
import { isQuestionable, withBackups } from '../src/lib/engine/substitution';
import { questionNoticesDue } from '../src/lib/push/outs';
import { lateEntryOpen, playerStarted, rulesLockTime } from '../src/lib/engine/contestState';
import { buildLeaderboard } from '../src/lib/engine/leaderboard';
import { nudgeMessage, timeLeft } from '../src/components/RemindInvitees';
import { athleteOf, splitMultiGame } from '../src/lib/engine/athlete';
import { gameDay, keysForUids, linesMessage, newlyLined } from '../src/lib/push/lines';
import { reminderDue, reminderMessage, reminderTargets } from '../src/lib/push/reminders';
import { planInbox, readInbox, type InboxItem } from '../src/lib/push/inboxPlan';
import { debtsFor, outstanding, resultMessages, settle, settlementKeys } from '../src/lib/engine/settlement';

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

  /* ---------------------------------------------------------- money -- */
  const finish = [
    { uid: 'u1', displayName: 'Morgan Wingerd', total: 150.2 }, // for fun
    { uid: 'u2', displayName: 'Jacob White', total: 140 },
    { uid: 'u3', displayName: 'Jaren Eells', total: 120.5 },
    { uid: 'u4', displayName: 'Linn Points', total: 99 },
  ];
  const inBet = new Set(['u2', 'u3', 'u4']);
  const money = settle(finish, (u) => inBet.has(u), 5);
  check('the pot goes to the best finish among bettors', money?.winner.uid === 'u2', JSON.stringify(money?.winner));
  check('everyone else in the bet owes', money?.owing.map((p) => p.uid).join() === 'u3,u4');
  check('the for-fun leader is noted, not paid', money?.leaderName === 'Morgan Wingerd');
  check('people are addressed by person key', money?.owing[0].key === 'jaren-eells');
  check('nobody owes anything with one bettor', settle(finish, (u) => u === 'u2', 5) === null);
  check('a zero stake is no bet', settle(finish, (u) => inBet.has(u), 0) === null);
  check('the Bank finds everyone in it', money ? settlementKeys(money).sort().join() === 'jacob-white,jaren-eells,linn-points' : false);

  const contests = [
    { id: 'c1', name: 'Sunday', settlement: money, wagerPaid: ['u4'], lockTime: '2026-12-20T18:00:00Z', finalizedAt: '2026-12-21T04:00:00Z' },
  ];
  const jacobs = debtsFor(contests, 'u2', 'jacob-white');
  check('the winner is owed by each loser', jacobs.owedToMe.length === 2 && jacobs.iOwe.length === 0);
  check('a payment ticked off shows as paid', jacobs.owedToMe.find((d) => d.other.uid === 'u4')?.paid === true);
  check('only unpaid ones need attention', outstanding(jacobs) === 1);
  const mine = debtsFor(contests, 'u3', 'jaren-eells');
  check('a loser owes the winner', mine.iOwe.length === 1 && mine.iOwe[0].other.name === 'Jacob White' && mine.iOwe[0].amount === 5);
  check('found by person key on another device', debtsFor(contests, 'some-other-device', 'jaren-eells').iOwe.length === 1);
  check('someone outside the bet owes nothing', outstanding(debtsFor(contests, 'u1', 'morgan-wingerd')) === 0);

  const said = Object.fromEntries(resultMessages('Sunday', finish, money).map((m) => [m.to, m.body]));
  check('the contest winner is told they won, and that the pot went on', said['morgan-wingerd'] === "You won with 150.2! You weren't in, so the pot goes to Jacob W.", said['morgan-wingerd']);
  check('the pot winner is told who owes them', said['jacob-white'] === "Morgan W. won but wasn't in. You take the pot: 2 owe you $5.", said['jacob-white']);
  check('a loser is told who they owe', said['jaren-eells'] === "Morgan W. won but wasn't in. You owe Jacob W. $5.", said['jaren-eells']);
  check('a for-fun player is not told they owe', !/owe/.test(said['morgan-wingerd'] ?? ''));
  check('everyone hears who won', said['linn-points']?.startsWith('Morgan W. won'), said['linn-points']);
  // The leader was playing for fun: the pot goes to the next one in on the money.
  {
    const rows = [
      { uid: 'u-m', displayName: 'Morgan Wingerd', rank: 1, total: 150.2 },
      { uid: 'u-j', displayName: 'Jacob White', rank: 2, total: 140 },
      { uid: 'u-r', displayName: 'Jaren Eells', rank: 3, total: 120 },
      { uid: 'u-l', displayName: 'Linn Points', rank: 4, total: 100 },
    ];
    const s2 = settle(rows, (uid) => uid !== 'u-m' && uid !== 'u-l', 5)!;
    check('the pot skips a winner playing for fun', s2.winner.name === 'Jacob White' && s2.owing.map((p) => p.name).join() === 'Jaren Eells');
    const told = Object.fromEntries(resultMessages('X', rows, s2).map((m) => [m.to, m.body]));
    check('the for-fun winner is told the pot went on', told['morgan-wingerd'] === "You won with 150.2! You weren't in, so the pot goes to Jacob W.", told['morgan-wingerd']);
    check('the pot winner is told it is theirs', told['jacob-white'] === "Morgan W. won but wasn't in. You take the pot: 1 owes you $5.", told['jacob-white']);
    check('whoever owes is told who', told['jaren-eells'] === "Morgan W. won but wasn't in. You owe Jacob W. $5.", told['jaren-eells']);
    check('someone not betting hears where the pot went', told['linn-points'] === "Morgan W. won but wasn't in. Pot goes to Jacob W.", told['linn-points']);
  }
  {
    const rows = [
      { uid: 'u-j', displayName: 'Jacob White', rank: 1, total: 140 },
      { uid: 'u-r', displayName: 'Jaren Eells', rank: 2, total: 120 },
      { uid: 'u-l', displayName: 'Linn Points', rank: 3, total: 100 },
    ];
    const s3 = settle(rows, (uid) => uid !== 'u-l', 5)!;
    const told = Object.fromEntries(resultMessages('X', rows, s3).map((m) => [m.to, m.body]));
    check('a winner in on the money: short and clear', told['jacob-white'] === 'You won with 140.0! You take the pot: 1 owes you $5.', told['jacob-white']);
    check('a loser in on the money: short and clear', told['jaren-eells'] === 'Jacob W. won with 140.0. You owe Jacob W. $5.', told['jaren-eells']);
    check('someone playing for fun: just who won', told['linn-points'] === 'Jacob W. won with 140.0.', told['linn-points']);
  }
  check('no money, no money line', !resultMessages('X', finish, null).some((m) => /owe|pot/.test(m.body)));

  // ---- groups, sub-groups and the default invite list ----
  {
    const pools: Pool[] = [
      { id: 'ff', name: 'Friends and family' },
      { id: 'arctic', name: 'Arctic' },
      { id: 'wives', name: 'Wives', parent: 'ff', offByDefault: true },
    ];
    const person = (key: string, poolIds: string[]): Person => ({
      key, firstName: key, lastName: 'x', displayName: key, uid: `u-${key}`, pools: poolIds, deviceIds: [],
    });
    const dir: Record<string, Person> = {
      jaren: person('jaren', ['ff', 'arctic']),
      jacob: person('jacob', ['ff']),
      wife: person('wife', ['ff', 'wives']),
      wife2: person('wife2', ['ff', 'wives']),
      sam: person('sam', ['arctic']),
      newbie: person('newbie', []),
    };
    check('a sub-group is never a contest group', groupPools(dir.wife.pools, pools).join() === 'ff');
    check('two real groups stay two', groupPools(dir.jaren.pools, pools).join() === 'ff,arctic');
    const ff = groupMembers(dir, 'ff', 'jaren').map((p) => p.key);
    check('wives are part of friends and family', ff.includes('wife') && ff.includes('wife2') && !ff.includes('sam') && !ff.includes('jaren'), ff.join());
    check('a wife starts unchecked for a friends-and-family creator', !invitedByDefault(dir.wife, dir.jaren.pools, 'ff', pools));
    check('everyone else starts checked', invitedByDefault(dir.jacob, dir.jaren.pools, 'ff', pools));
    check('a wife creating a contest sees the other wives checked', invitedByDefault(dir.wife2, dir.wife.pools, 'ff', pools));
    check('the wives rule does not touch other groups', invitedByDefault(dir.sam, dir.jaren.pools, 'arctic', pools));
    check('the Wives tag shows beside her name', subGroupsOf(dir.wife, 'ff', pools).map((p) => p.name).join() === 'Wives');
    check('someone with no group has nobody to invite', groupPools(dir.newbie.pools, pools).length === 0);
  }

  // ---- an unchecked person is not caught up into the contest later ----
  {
    const late: Person = { key: 'late', firstName: 'Late', lastName: 'X', displayName: 'Late X', uid: 'u-late', pools: ['ff'], deviceIds: [] };
    const skipped = contest('left-off', 'someone-else', 'Someone Else', future, { poolIds: ['ff'], uninvitedKeys: ['late'] });
    const asked: string[] = [];
    const deps: CatchUpDeps = {
      getGroupContests: async () => [skipped],
      getContestsOwnedBy: async () => [],
      addInvites: async (id) => void asked.push(id),
      notifyPeople: async () => true,
    };
    const r = await catchUpNewMember(late, 'ff', { late }, deps);
    check('a person the creator unchecked is not invited by catch-up', r.received === 0 && asked.length === 0, JSON.stringify(r));
    // Reese: joined by code first, assigned to the group after.
    const reese: Person = { key: 'reese', firstName: 'Reese', lastName: 'X', displayName: 'Reese X', uid: 'u-reese', pools: ['ff'], deviceIds: ['d-reese'] };
    const joined = contest('reese-joined', 'someone-else', 'Someone Else', future, { poolIds: ['ff'], members: ['someone-else', 'd-reese'] });
    const turnedDown = contest('reese-declined', 'someone-else', 'Someone Else', future, { poolIds: ['ff'], declinedBy: ['u-reese'] });
    const asked2: string[] = [];
    const r2 = await catchUpNewMember(reese, 'ff', { reese }, {
      ...deps,
      getGroupContests: async () => [joined, turnedDown],
      addInvites: async (id) => void asked2.push(id),
    });
    check('someone already in a contest is not invited to it again', r2.received === 0 && asked2.length === 0, JSON.stringify(asked2));
  }

  // ---- the 30-minute reminder ----
  {
    const now = Date.parse('2026-12-20T18:00:00Z');
    const base = { id: 'c1', name: 'Sunday slate', lockTime: '2026-12-20T18:30:00Z' };
    check('due 30 minutes out', reminderDue(base, now));
    check('not due 31 minutes out', !reminderDue({ ...base, lockTime: '2026-12-20T18:31:00Z' }, now));
    check('not due after lock', !reminderDue({ ...base, lockTime: '2026-12-20T17:59:00Z' }, now));
    check('not sent twice', !reminderDue({ ...base, reminderSentAt: '2026-12-20T17:59:00Z' }, now));
    const people = {
      done: { uid: 'u-done', deviceIds: ['d-done'] },
      joined: { uid: 'u-joined', deviceIds: [] },
      invited: { uid: 'u-inv', deviceIds: [] },
      phone: { uid: 'u-phone', deviceIds: ['d-old-phone'] },
      nope: { uid: 'u-nope', deviceIds: [] },
      leftoff: { uid: 'u-left', deviceIds: [] },
      stranger: { uid: 'u-stranger', deviceIds: [] },
    };
    const contest = {
      ...base,
      members: ['u-done', 'u-joined', 'd-old-phone'],
      inviteKeys: ['invited', 'nope', 'done'],
      declinedBy: ['u-nope'],
      uninvitedKeys: ['leftoff'],
    };
    const to = reminderTargets(contest, people, new Set(['d-done']));
    check('reminds joined and invited people who have not submitted', to.join() === 'invited,joined,phone', to.join());
    check('someone who submitted on another device is not reminded', !to.includes('done'));
    check('a declined invite is not reminded', !to.includes('nope'));
    check('someone the creator left off is not reminded', !to.includes('leftoff'));
    check('a stranger is not reminded', !to.includes('stranger'));
    check('the message says how long', reminderMessage(contest, now).body === "Sunday slate locks in 30 minutes and you haven't submitted a lineup yet.");
  }

  // ---- "lines are up" ----
  {
    const g = (id: string, start: string, spread?: number) => ({
      id, startTime: start, home: { abbreviation: 'LAL' }, away: { abbreviation: 'POR' },
      spread: spread === undefined ? null : { homeSpread: spread },
    });
    const before = [g('1', '2026-12-22T03:00:00Z', -4.5), g('2', '2026-12-24T03:00:00Z'), g('3', '2026-12-26T03:30:00Z')];
    const after = [g('1', '2026-12-22T03:00:00Z', -4.5), g('2', '2026-12-24T03:00:00Z', 2.5), g('3', '2026-12-26T03:30:00Z')];
    const added = newlyLined(before, after);
    check('only the game that just got a line counts', added.map((x) => x.id).join() === '2');
    check('a line already there is never news again', newlyLined(after, after).length === 0);
    check('a 7pm Pacific game is filed under its own day', gameDay('2026-12-24T03:00:00Z') === 'Wed', gameDay('2026-12-24T03:00:00Z'));
    const msg = linesMessage('Blazers week', added);
    check('the message names the game and its day', msg.body === 'Blazers week: POR @ LAL (Wed). Make your pick.' && msg.title === 'A line is up', msg.body);
    const keys = keysForUids({ a: { uid: 'u-a', deviceIds: [] }, b: { uid: 'u-b', deviceIds: ['d-b'] }, c: { uid: 'u-c' } }, new Set(['u-a', 'd-b']));
    check('only entrants are told', keys.join() === 'a,b', keys.join());
  }

  // ---- one person, several games ----
  {
    const players = [
      { id: 'deni', gameId: 'g3', name: 'Deni' },
      { id: 'deni', gameId: 'g1', name: 'Deni' },
      { id: 'deni', gameId: 'g2', name: 'Deni' },
      { id: 'tatum', gameId: 'g2', name: 'Tatum' },
    ];
    const split = splitMultiGame(players, ['g1', 'g2', 'g3']);
    const ids = split.map((p) => p.id);
    check('every appearance gets its own id', new Set(ids).size === 4, ids.join());
    check('the first game keeps the plain id', split.find((p) => p.gameId === 'g1')?.id === 'deni');
    check('later games get their own', split.find((p) => p.gameId === 'g3')?.id === 'deni-gg3', ids.join());
    check('stats still find the person', split.every((p) => p.name !== 'Deni' || athleteOf(p) === 'deni'));
    check('someone in one game is untouched', split.find((p) => p.name === 'Tatum')?.id === 'tatum' && !(split.find((p) => p.name === 'Tatum') as { athleteId?: string } | undefined)?.athleteId);
  }

  // ---- the creator's "you haven't joined" reminder ----
  check('time left reads naturally', timeLeft(27 * 3600_000) === '1 day 3 hours' && timeLeft(5 * 3600_000) === '5 hours' && timeLeft(40 * 60_000) === '40 minutes' && timeLeft(48 * 3600_000) === '2 days', [timeLeft(27 * 3600_000), timeLeft(5 * 3600_000), timeLeft(40 * 60_000), timeLeft(48 * 3600_000)].join(' | '));
  check('the reminder says what it should', nudgeMessage('Blazer Games', 27 * 3600_000).body === "Looks like you haven't joined Blazer Games yet. You still have 1 day 3 hours until it starts!");

  // ---- swapping a ruled-out player ----
  {
    const now = Date.parse('2026-12-24T00:00:00Z');
    const hrs = (h: number) => new Date(now + h * 3600_000).toISOString();
    const game = (id: string, startH: number, home: string, away: string, state = 'pre') =>
      ({ id, sport: 'nba', startTime: hrs(startH), state, home: { id: home, abbreviation: home }, away: { id: away, abbreviation: away }, shortName: id }) as never;
    const games = [game('g1', -1, 'BKN', 'POR', 'in'), game('g2', 1.5, 'BOS', 'POR'), game('g3', 3, 'LAL', 'DEN')];
    const p = (id: string, gameId: string, salary: number, pos = 'G', proj = 10) =>
      ({ id, sport: 'nba', gameId, salary, positions: [pos], position: pos, name: id, teamAbbr: 'X', opponentAbbr: 'Y', isHome: true, projection: { raw: proj, normalized: proj } }) as never;
    const pool = [p('morant', 'g2', 5600), p('cheap', 'g2', 4000, 'G', 20), p('pricey', 'g2', 7000), p('later', 'g3', 5000, 'G', 30), p('started', 'g1', 3000), p('big', 'g3', 3000, 'C')];
    const byId = new Map(pool.map((x: { id: string }) => [x.id, x])) as never;
    const slots = [{ id: 's1', label: 'G', positions: ['G'] }, { id: 's2', label: 'G', positions: ['G'] }] as never;
    const lineup = [{ slotId: 's1', playerId: 'morant', captain: true }, { slotId: 's2', playerId: 'cheap' }];
    const outs = { morant: { status: 'Out', name: 'Ja Morant', gameId: 'g2', at: hrs(-0.5) } };
    const ctx = { outs, players: byId, games, slots };
    const swap = (inId: string, atH = 0) => applySubs(lineup, { s1: { out: 'morant', in: inId, at: hrs(atH) } }, ctx);

    check('a ruled-out player can be swapped for someone cheaper', swap('later').lineup[0].playerId === 'later' && swap('later').replaced.get('s1') === 'morant');
    check('the captain flag stays with the slot', swap('later').lineup[0].captain === true);
    check('no extra money: a pricier replacement is refused', swap('pricey').lineup[0].playerId === 'morant');
    check('someone already in the lineup cannot come in', swap('cheap').lineup[0].playerId === 'morant');
    check('a replacement whose game started is refused', swap('started').lineup[0].playerId === 'morant');
    check('a replacement must fit the slot', swap('big').lineup[0].playerId === 'morant');
    check('a swap made after the out player\'s game started is refused', swap('later', 2).lineup[0].playerId === 'morant');
    check('a player not ruled out cannot be swapped', applySubs(lineup, { s1: { out: 'morant', in: 'later', at: hrs(0) } }, { ...ctx, outs: {} }).lineup[0].playerId === 'morant');
    check('the swap is offered while his game is still to come', swapsOpen(lineup, { outs, players: byId, games, now }).map((l) => l.playerId).join() === 'morant');
    const options = swapCandidates(pool[0], (slots as unknown as never[])[0], { players: pool, games, taken: new Set(['morant', 'cheap']), outs, now }).map((x: { id: string }) => x.id);
    check('replacement options: affordable, eligible, not started, best first', options.join() === 'later', options.join());
    check('the swap window is the two hours before the game', inSubWindow(game('w', 1.9, 'A', 'B'), now) && !inSubWindow(game('w', 2.1, 'A', 'B'), now) && !inSubWindow(game('w', -0.1, 'A', 'B', 'in'), now));
    check('Out and suspensions open a swap; questionable does not', isRuledOut('Out') && isRuledOut('Suspension') && !isRuledOut('Questionable') && !isRuledOut('Day-To-Day'));

    // finding outs and telling people
    const nbaRoster = { athletes: [{ id: '4279888', displayName: 'Ja Morant', injuries: [{ status: 'Out' }] }, { id: '1', displayName: 'Healthy', injuries: [] }] };
    const nflRoster = { athletes: [{ position: 'offense', items: [{ id: '22', displayName: 'Some Back', injuries: [{ status: 'Questionable' }] }] }] };
    const fromNba = injuriesFromRoster(nbaRoster);
    check('injuries are read off a basketball roster, with names', fromNba.get('4279888')?.status === 'Out' && fromNba.get('4279888')?.name === 'Ja Morant' && !fromNba.has('1'));
    check('injuries are read off a grouped football roster', injuriesFromRoster(nflRoster).get('22')?.status === 'Questionable');
    const openGames = [game('t1', 1, 'BKN', 'POR'), game('t2', 1.5, 'BOS', 'MIA')];
    const order = teamsToCheck(openGames as never, { 'nba-BKN': hrs(-0.5), 'nba-POR': hrs(-0.01) }, now).map((t) => t.key);
    check('teams are checked least-recently-first, skipping ones just checked', order.join() === 'nba-BOS,nba-MIA,nba-BKN', order.join());
    const multi = [game('m1', 1, 'BKN', 'POR'), game('m2', 30, 'BOS', 'POR')];
    check('a bare listing is for his team\'s first game', gameForListing('4279888', 'POR', 'nba', multi as never) === 'm1');
    check('a listing with a game in its id is for that game', gameForListing('4279888-gm2', 'POR', 'nba', multi as never) === 'm2');
    const r = rosterOf([{ playerId: 'morant' }, { playerId: 'cheap' }], { s1: { out: 'cheap', in: 'later', at: hrs(0) } }, { morant: { salary: 5600 } });
    check('a roster counts swaps already made', [...r.pids].sort().join() === 'later,morant' && r.salary.morant === 5600);
    const rosters = new Map([['u-a', r], ['u-b', rosterOf([{ playerId: 'later' }], undefined, {})]]);
    const due = outNoticesDue(rosters, outs, games as never, {}, now);
    check('only people holding the out player are told', due.length === 1 && due[0].uid === 'u-a' && due[0].salary === 5600);
    check('nobody is told twice', outNoticesDue(rosters, outs, games as never, { 'u-a|morant': 'x' }, now).length === 0);
    check('nobody is told once his game has started', outNoticesDue(rosters, outs, games as never, {}, now + 2 * 3600_000).length === 0);
    const msg = outMessage('Blazer Games', outs.morant, 5600);
    check('the message says who, where, and how much', msg.title === 'Ja Morant is out' && msg.body === 'Pick a replacement in Blazer Games before his game starts — up to $5,600.', msg.body);
  }

  // ---- when a payer said they paid ----
  {
    const settled = {
      id: 'c9', name: 'Paid Check', finalizedAt: '2026-12-20T00:00:00Z', lockTime: '2026-12-19T00:00:00Z',
      settlement: { amount: 5, winner: { uid: 'u-w', name: 'Win Ner', key: 'win-ner' }, owing: [{ uid: 'u-p', name: 'Pay Er', key: 'pay-er' }, { uid: 'u-q', name: 'Quiet One', key: 'quiet-one' }] },
      wagerPaid: [], paidClaims: { 'u-p': '2026-12-23T23:12:00Z' },
    };
    const winner = debtsFor([settled as never], 'u-w', 'win-ner');
    check('the winner sees when someone said they paid', winner.owedToMe.find((d) => d.other.uid === 'u-p')?.claimedAt === '2026-12-23T23:12:00Z');
    check('and no date for someone who has not', !winner.owedToMe.find((d) => d.other.uid === 'u-q')?.claimedAt);
    check('the payer sees their own date', debtsFor([settled as never], 'u-p', 'pay-er').iOwe[0]?.claimedAt === '2026-12-23T23:12:00Z');
  }

  // ---- late entries ----
  {
    // Around the real clock: the leaderboard asks whether a game has started as of now.
    const now = new Date();
    const at = (h: number) => new Date(now.getTime() + h * 3600_000).toISOString();
    const g = (id: string, h: number, state = 'pre') => ({ id, sport: 'nba', startTime: at(h), state, home: { id: 'h' }, away: { id: 'a' } });
    const base = { lockTime: at(-1), lastGameStart: at(3), finalizedAt: null, games: [g('early', -1, 'in'), g('late', 3)] };
    check('the rules lock moves to the last game when late entry is on', rulesLockTime({ ...base, lateEntry: true }) === at(3) && rulesLockTime({ ...base, lateEntry: false }) === at(-1));
    check('late entry is open after the start while a game is still to come', lateEntryOpen({ ...base, lateEntry: true } as never, now));
    check('and not without the setting', !lateEntryOpen({ ...base, lateEntry: false } as never, now));
    check('and not once every game has started', !lateEntryOpen({ ...base, lateEntry: true, games: [g('early', -1, 'in'), g('late', -0.5, 'in')] } as never, now));
    check('a player in a started game is started', playerStarted({ sport: 'nba', gameId: 'early' }, base.games as never, now) && !playerStarted({ sport: 'nba', gameId: 'late' }, base.games as never, now));

    const players = new Map([
      ['p-early', { id: 'p-early', sport: 'nba', gameId: 'early', salary: 5000, positions: ['G'], position: 'G', normalizedPoints: 12, rawPoints: 12, projection: { raw: 10, normalized: 10 }, name: 'Early Guy' }],
      ['p-late', { id: 'p-late', sport: 'nba', gameId: 'late', salary: 5000, positions: ['G'], position: 'G', normalizedPoints: 0, rawPoints: 0, projection: { raw: 10, normalized: 10 }, name: 'Late Guy' }],
    ]) as never;
    const contest = {
      ...base, lateEntry: true, id: 'c', rosterSlots: [{ id: 's1', label: 'G', positions: ['G'] }, { id: 's2', label: 'G', positions: ['G'] }],
      scoring: {}, salaryCapInfo: { cap: 50000 }, gameWinner: { enabled: false, bonusPoints: 0, bonusPercent: 0 }, captain: { enabled: false, multiplier: 1.5 },
      games: [g('early', -1, 'in'), g('late', 3)],
    } as never;
    const entries = [{ uid: 'u-other', displayName: 'Other Person', lineup: [{ slotId: 's1', playerId: 'p-early' }, { slotId: 's2', playerId: 'p-late' }], picks: {} }];
    const standings = [{ uid: 'u-other', displayName: 'Other Person', submitted: true }];
    const rows = buildLeaderboard({ contest, standings: standings as never, entries: entries as never, players, selfUid: 'u-me', locked: true });
    const lines = rows[0].lines ?? [];
    check('someone else\'s started player shows', lines.some((l) => l.player?.id === 'p-early'));
    check('someone else\'s unstarted player stays hidden', lines.some((l) => l.hidden) && !lines.some((l) => l.player?.id === 'p-late'));
    const mine = buildLeaderboard({ contest, standings: standings as never, entries: entries as never, players, selfUid: 'u-other', locked: true });
    check('your own lineup is never hidden from you', (mine[0].lines ?? []).every((l) => !l.hidden));
  }

  // ---- questionable players and backups ----
  {
    check('day-to-day, questionable and doubtful are in doubt', ['Day-To-Day', 'Questionable', 'Doubtful'].every(isQuestionable) && !isQuestionable('Out'));
    const backups = { s1: { for: 'p-q', in: 'p-b', at: '2026-12-28T10:00:00Z' } };
    const none = withBackups(undefined, backups, {});
    check('a backup does nothing while he is only questionable', !none || Object.keys(none).length === 0);
    const outs = { 'p-q': { status: 'Out', at: '2026-12-28T12:00:00Z' } };
    const merged = withBackups(undefined, backups, outs);
    check('once he is ruled out the backup becomes a swap, timed to the ruling', merged?.s1?.in === 'p-b' && merged?.s1?.at === '2026-12-28T12:00:00Z');
    const manual = withBackups({ s1: { out: 'p-q', in: 'p-m', at: '2026-12-28T12:30:00Z' } }, backups, outs);
    check('a swap made by hand wins over the backup', manual?.s1?.in === 'p-m');
    const now = Date.parse('2026-12-28T15:00:00Z');
    const games = [{ id: 'g', sport: 'nba', startTime: '2026-12-28T18:00:00Z', state: 'pre', home: { id: 1 }, away: { id: 2 } }];
    const rosters = new Map([['u1', { pids: new Set(['p-q']), salary: {} }], ['u2', { pids: new Set(['p-q']), salary: {} }]]);
    const q = { 'p-q': { status: 'Questionable', name: 'Q Guy', gameId: 'g', at: '2026-12-28T14:00:00Z' } };
    const due = questionNoticesDue(rosters, q, new Map([['u2', new Set(['p-q'])]]), {}, now, games);
    check('only holders without a backup are told', due.length === 1 && due[0].uid === 'u1');
    check('and only once', questionNoticesDue(rosters, q, new Map(), { 'u1|p-q': 'x', 'u2|p-q': 'x' }, now, games).length === 0);
  }

  // ---- joining a group from its QR code ----
  {
    const pools = [{ id: 'arctic', name: 'Arctic', joinCode: 'k7m2xq9p' }, { id: 'ff', name: 'Friends and family' }];
    const person = { key: 'office-guy', firstName: 'Office', lastName: 'Guy', displayName: 'Office Guy', uid: 'u-og', pools: [] as string[], deviceIds: [] };
    const saved: string[][] = [];
    const told: string[] = [];
    const caught: string[] = [];
    const deps = {
      loadPools: async () => pools,
      loadPeople: async () => ({ 'office-guy': person }),
      setPersonPools: async (_key: string, next: string[]) => void saved.push(next),
      catchUp: async (_p: unknown, poolId: string) => (caught.push(poolId), { received: 0, sent: 0 }),
      notify: async (_to: string[], message: { body: string }) => (told.push(message.body), true),
    } as never;
    const joined = await joinGroupByCode('k7m2xq9p', 'office-guy', deps);
    check('the QR code puts them in its group', typeof joined === 'object' && joined?.id === 'arctic' && saved[0]?.join() === 'arctic');
    check('they get the group\'s open invites', caught.join() === 'arctic');
    check('Jaren is told', told[0] === 'Office Guy joined Arctic with its QR code.', told[0]);
    check('a wrong code joins nothing', (await joinGroupByCode('nope', 'office-guy', deps)) === 'bad-code');
    check('a group with no code cannot be joined by guessing its name', (await joinGroupByCode('ff', 'office-guy', deps)) === 'bad-code');
    check('someone not signed in yet is not joined', (await joinGroupByCode('k7m2xq9p', 'nobody', deps)) === null);
  }

  console.log(`\n${pass} checks passed`);
  if (failures.length > 0) {
    console.error(`${failures.length} FAILED:`);
    for (const failure of failures) console.error(`  ✗ ${failure}`);
    process.exit(1);
  }
  console.log('invite checks OK');
})();
