// Regression and feature tests (counted apart): authorship, the whole file.
// The base half of authorship: a commit's message is kept with its revision (at most 2,048 bytes), and a call's actor
// is an id of 1–128 UTF-8 bytes, refused `invalid_data` otherwise, before the call runs.
import { afterEach } from 'node:test';
import { chain } from '../dsl/run.ts';
import {
  addToSet,
  as,
  commit,
  createSet,
  deleteProject,
  draft,
  project,
  publishSet,
  put,
  refused,
  revisions,
  see,
  table,
  head,
  writer,
  recorded,
  rev,
  revert,
  fork,
  on,
  rename,
  merge,
  migrate,
  putMany,
  nowait,
  patchMany,
  settle,
  remove,
  squash,
  exportTo,
  pin,
  setSchema,
  apply,
  importFrom,
  removeMany,
  deleteBranch,
  restoreBranch,
  audited,
  blame,
  editors,
} from '../dsl/actions.ts';
import { num, obj, str } from '../dsl/schema.ts';
import { auditChain } from '../harness/recorder.ts';
import { moduleChain } from '../invariants/audit.ts';
import { closeAll } from '../harness/db.ts';

// Each chain's engines closed when it ends: most chains here have a database of their own.
afterEach(closeAll);

const longestMessage = 'é'.repeat(1024); // 2,048 UTF-8 bytes
const longestActorId = 'é'.repeat(64); // 128 UTF-8 bytes

chain('commit messages: kept with the revision of a commit, a partial commit and a published change set', [
  table('prices', obj({ amount: num })),
  put('prices', 'tea', { amount: 5 }),
  commit({ label: 'winter-prices', message: 'winter prices' }),
  put('prices', 'tea', { amount: 6 }),
  put('prices', 'coffee', { amount: 9 }),
  commit({ select: [{ table: 'prices', id: 'tea' }], label: 'tea-raised', message: 'tea goes up' }),
  commit({ label: 'coffee-added' }), // no message
  revisions('main', ['coffee-added', 'tea-raised: tea goes up', 'winter-prices: winter prices', '?']),
  put('prices', 'coffee', { amount: 10 }),
  createSet('coffee-price'), // change sets are not modelled: literals decide from here
  addToSet('coffee-price', [{ table: 'prices', id: 'coffee' }]),
  refused('invalid_data', undefined, commit({ message: `${longestMessage}!` })),
  refused('invalid_data', undefined, commit({ select: [{ table: 'prices' }], message: `${longestMessage}!` })),
  refused('invalid_data', undefined, publishSet('coffee-price', { message: `${longestMessage}!` })),
  publishSet('coffee-price', { label: 'coffee-raised', message: longestMessage }),
  revisions('main', [
    `coffee-raised: ${longestMessage}`,
    'coffee-added',
    'tea-raised: tea goes up',
    'winter-prices: winter prices',
    '?',
  ]),
]);

chain(
  'actor ids: 1–128 UTF-8 bytes on any handle; another id is refused before the call runs',
  [
    table('prices', obj({ amount: num })),
    as({ actor: { id: 'alice' } }, put('prices', 'tea', { amount: 5 })),
    as({ actor: { id: longestActorId } }, put('prices', 'coffee', { amount: 9 })),
    refused('invalid_data', undefined, as({ actor: { id: '' } }, put('prices', 'tea', { amount: 6 }))),
    refused(
      'invalid_data',
      undefined,
      as({ actor: { id: `${longestActorId}!` } }, put('prices', 'tea', { amount: 6 })),
    ),
    refused('invalid_data', undefined, as({ actor: { id: 17 } }, put('prices', 'tea', { amount: 6 }))),
    refused('invalid_data', undefined, as({ actor: { id: '' } }, see(draft(), 'prices', 'tea'))),
    see(draft(), 'prices', 'tea', { amount: 5 }),
    project('archive'),
    refused('invalid_data', undefined, as({ actor: { id: '' } }, deleteProject('archive'))),
    as({ actor: { id: 'alice' } }, deleteProject('archive')),
  ],
  { model: false },
);

// Facts and their flush, with the test recorder (harness/recorder.ts) where a chain reads facts,
// and the writers of rows on the audit module at level `edits`; every chain runs on a database of its own and ends with
// A2 and A7.
const [alice, bob, cara, dan, eve] = ['alice', 'bob', 'cara', 'dan', 'eve'].map((id) => ({ actor: { id } }));
const cups = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, k) => ({
    id: `cup-${String(from + k).padStart(3, '0')}`,
    data: { price: 2, title: 'A cup', origin: 'Assam' },
  }));
const raisePrice = [{ op: 'replace', path: '/price', value: 3 }];

moduleChain(
  "writers: an equal write keeps the writer; an edit back to Head shows Head's writer and is no edit",
  'edit_back',
  [
    table('prices', obj({ amount: num })),
    as(alice, put('prices', 'tea', { amount: 5 })),
    writer(draft(), 'prices', 'tea', 'alice'),
    as(bob, put('prices', 'tea', { amount: 5 })), // the same value: nothing written
    writer(draft(), 'prices', 'tea', 'alice'),
    commit({ label: 'tea-priced' }),
    as(bob, put('prices', 'tea', { amount: 7 })),
    writer(draft(), 'prices', 'tea', 'bob'),
    as(bob, put('prices', 'tea', { amount: 5 })), // back to Head's value
    writer(draft(), 'prices', 'tea', 'alice'),
    writer(head(), 'prices', 'tea', 'alice'),
    as(bob, put('prices', 'coffee', { amount: 9 })),
    as(bob, remove('prices', 'coffee')), // added and removed in one Draft
    editors(draft(), []), // net: neither that nor the edit back to Head is a change
    as(bob, removeMany('prices', ['tea'])),
    audited({ table: 'prices', edits: true }, [
      'createTable unknown',
      'put alice',
      'put bob',
      'put bob',
      'put bob',
      'remove bob',
      'remove bob',
      'removeMany bob',
    ]),
  ],
  { level: 'edits' },
);

moduleChain(
  'writers and editors (the story): the last editor of a row through partial commits and reverts, a fork, a rename, a merge, a migration, a job',
  'story',
  [
    table('teas', obj({ price: num, title: str })),
    as(alice, put('teas', 'green', { price: 5, title: 'Green' })),
    as(alice, put('teas', 'black', { price: 4, title: 'Black' })),
    commit({ label: 'first-teas' }),
    as(alice, put('teas', 'green', { price: 6, title: 'Green' })),
    as(bob, put('teas', 'green', { price: 6, title: 'Sencha' })),
    as(
      cara,
      commit({ select: [{ table: 'teas', id: 'green', path: ['price'] }], label: 'price-up', message: 'dearer' }),
    ),
    blame(rev('price-up'), 'teas', 'green', 'bob, price-up by cara, partial: dearer'), // the row's last editor
    writer(draft(), 'teas', 'green', 'bob'),
    editors(rev('price-up'), ['bob 1']), // against the revision before it
    editors(draft(), []), // known gap: the field publish gave Head's row the Draft row's stamp, so Bob's title is not counted
    as(dan, revert({ select: [{ table: 'teas', id: 'green', path: ['title'] }] })),
    see(draft(), 'teas', 'green', { price: 6, title: 'Green' }),
    writer(draft(), 'teas', 'green', 'bob'), // equal to Head's row: Head's writer
    audited({ op: 'revert' }, ['revert dan']),
    editors(draft(), []), // the Draft is Head again
    fork('feature', head()),
    on('feature', as(eve, put('teas', 'green', { price: 9, title: 'Green' }))),
    on('feature', as(alice, rename('teas', 'green', 'matcha'))),
    writer(draft('feature'), 'teas', 'matcha', 'eve'), // a rename keeps the writer
    editors(draft('feature'), ['eve 1']),
    audited({ table: 'teas', op: 'rename', edits: true }, ['rename alice']),
    on('feature', commit({ label: 'feature-done' })),
    as(cara, merge(head('feature'))),
    writer(draft(), 'teas', 'matcha', 'cara'), // the merge changed its data
    writer(draft(), 'teas', 'black', 'alice'),
    editors(draft(), ['cara 1']),
    as(bob, migrate([{ table: 'teas', op: 'add', path: ['origin'], schema: str, default: 'Assam' }])),
    writer(draft(), 'teas', 'matcha', 'cara'), // a migration changes no writer
    writer(draft(), 'teas', 'black', 'alice'),
    editors(draft(), ['cara 1']), // the merged row; a row the migration only rewrote keeps an older time
    commit({ label: 'merged' }),
    editors(rev('merged'), ['cara 1']), // a revision with a migration: its edited row still counts
    as(alice, putMany('teas', cups(0, 600))),
    commit({ label: 'cups' }),
    nowait(as(dan, patchMany('teas', { where: { data: { path: 'price', equals: 2 } } }, raisePrice))),
    as(eve, put('teas', 'cup-001', { price: 3, title: 'A cup', origin: 'Assam' })), // as the job leaves it: Eve's
    settle(),
    writer(draft(), 'teas', 'cup-000', 'dan'), // written by the job: its requester
    writer(draft(), 'teas', 'cup-001', 'eve'),
    writer(draft(), 'teas', 'cup-599', 'dan'),
    as(bob, remove('teas', 'black')),
    writer(draft(), 'teas', 'black', null),
    editors(draft(), ['dan 599', 'bob 1', 'eve 1']), // a removed row by its removal
    commit({ label: 'cups-raised' }),
    editors(rev('cups-raised'), ['dan 599', 'bob 1', 'eve 1']),
    squash({ before: 'cups-raised' }),
    writer(head(), 'teas', 'matcha', 'cara'), // a squash changes no writer
    writer(head(), 'teas', 'cup-000', 'dan'),
    writer(head(), 'teas', 'cup-001', 'eve'),
    as(dan, migrate([{ table: 'teas', op: 'add', path: ['grade'], schema: str, default: 'A' }])),
    commit({ label: 'graded' }),
    editors(rev('graded'), []), // a revision that holds only a migration
    audited({ actor: 'bob', edits: true }, [
      'put bob',
      'migrate bob',
      'job migrate queued bob',
      'job migrate visible bob',
      'remove bob',
    ]),
  ],
  { model: false, level: 'edits' },
);

auditChain(
  'nothing without effect: a refused call, a replayed call and a dry run leave no facts; a dry job records nothing',
  'no_effect',
  [
    table('prices', obj({ amount: num })),
    as(alice, put('prices', 'tea', { amount: 5 })),
    commit({ label: 'first-prices' }),
    exportTo(head(), 'prices-package'),
    recorded(['createProject: scope', 'createTable', 'put: rows', 'commit: commit', 'export']),
    refused('invalid_data', undefined, as(alice, put('prices', 'tea', { amount: 'five' }))),
    refused('no_changes', undefined, commit()),
    recorded([]),
    as({ ...alice, request: 'put-once' }, put('prices', 'tea', { amount: 6 })),
    as({ ...alice, request: 'put-once' }, put('prices', 'tea', { amount: 6 })), // replayed: the stored result
    as({ ...bob, request: 'commit-once' }, commit({ label: 'second-prices' })),
    as({ ...bob, request: 'commit-once' }, commit({ label: 'second-prices' })),
    as({ ...bob, request: 'pin-once' }, pin('first-prices', 'stable')),
    as({ ...bob, request: 'pin-once' }, pin('first-prices', 'stable')),
    recorded(['put: rows', 'commit: commit', 'pin']),
    setSchema('prices', obj({ amount: num, currency: str }), { dry: true }),
    as(cara, apply('prices-package', { dry: true })),
    settle(),
    recorded(['setSchema: schema, job queued', 'apply: job queued']), // the dry jobs' steps record nothing
  ],
  { model: false },
);

moduleChain(
  'writers of a package: an apply writes the rows it changes as its caller; an exact import keeps no writer',
  'packages',
  [
    table('stock', obj({ count: num })),
    as(
      alice,
      putMany(
        'stock',
        ['bolts', 'nails', 'nuts', 'screws', 'washers'].map((id) => ({ id, data: { count: 1 } })),
      ),
    ),
    commit({ label: 'counted' }),
    exportTo(head(), 'counted-stock'),
    as(bob, put('stock', 'bolts', { count: 2 })),
    as(bob, put('stock', 'nails', { count: 3 })),
    commit({ label: 'recounted' }),
    as(cara, apply('counted-stock')),
    writer(draft(), 'stock', 'bolts', 'cara'),
    writer(draft(), 'stock', 'nails', 'cara'),
    writer(draft(), 'stock', 'nuts', 'alice'),
    project('stock-copy'),
    as(dan, importFrom('counted-stock')),
    writer(draft(), 'stock', 'bolts', null), // the package's times: no record of them here
  ],
  { model: false, level: 'edits' },
);

auditChain(
  'scope: a branch deleted with the branch below it, then restored with it, names both in one fact each',
  'branch_scope',
  [
    table('notes', obj({ text: str })),
    commit({ label: 'notes-made' }),
    fork('draft-work', head()),
    on('draft-work', put('notes', 'idea', { text: 'An idea' })),
    on('draft-work', commit({ label: 'idea-noted' })),
    fork('review', head('draft-work')),
    recorded(['createProject: scope', 'createTable', 'commit: commit', 'fork', 'put: rows', 'commit: commit', 'fork']),
    as(alice, deleteBranch('draft-work', { cascade: true })),
    as(bob, restoreBranch('draft-work', { cascade: true })),
    recorded(['deleteBranch: scope draft-work review', 'restoreBranch: scope draft-work review']),
  ],
  { model: false },
);

// The audit module's journal (invariants/audit.ts: every chain on a database of its own, ending with A1, A3
// and A4). Its events: one story at each level; a lower level records fewer events, never other ones, and a
// revision keeps its message at every level. A dry save and a refused commit record nothing.
const tastingStory = (expected: string[]) => [
  table('teas', obj({ price: num })),
  as(alice, put('teas', 'green', { price: 5 })),
  as(bob, commit({ label: 'first-teas', message: 'first teas' })),
  as(cara, fork('tasting', head())),
  on('tasting', as(dan, migrate([{ table: 'teas', op: 'add', path: ['origin'], schema: str, default: 'Assam' }]))),
  as(eve, setSchema('teas', obj({ price: num, grade: str }), { dry: true })),
  refused('no_changes', undefined, as(bob, commit())),
  as(alice, pin('first-teas', 'stable')),
  as(eve, deleteBranch('tasting')),
  revisions('main', ['first-teas: first teas', '?']),
  audited({}, expected),
];
const adminEvents = ['createProject unknown', 'fork cara', 'pin alice', 'deleteBranch eve'];
moduleChain(
  'audit at changes: lifecycle calls, commits, schema saves and the phases of their jobs, each by its caller',
  'levels_changes',
  tastingStory([
    'createProject unknown',
    'createTable unknown',
    'commit bob',
    'fork cara',
    'migrate dan',
    'job migrate queued dan',
    'job migrate visible dan', // the job's step: its requester
    'pin alice',
    'deleteBranch eve',
  ]),
);
moduleChain('audit at admin: lifecycle calls only', 'levels_admin', tastingStory(adminEvents), { level: 'admin' });
moduleChain('audit off: nothing recorded; messages kept', 'levels_off', tastingStory([]), { level: 'off' });

// A deleted project's handle reads no journal: its `audit` member is not_found, as every other call of it.
moduleChain("audit: a deleted project's handle reads no journal", 'deleted_project', [
  table('teas', obj({ price: num })),
  deleteProject('p'),
  refused('not_found', undefined, audited({}, [])),
]);
