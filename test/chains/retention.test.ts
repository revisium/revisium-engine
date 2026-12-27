// Retention: soft delete and restore of branches (cascade), purge, the dry run of a squash with its reasons, the squash
// itself (the kept revisions read as before: I8; nothing unseen left: I10; nothing of a purge left: I9), automatic runs
// by a policy, history over a squashed range, and merges equal to a twin project that never squashed. Not modelled:
// literals decide.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chain, session } from '../dsl/run.ts';
import {
  as,
  branches,
  cancel,
  commit,
  deleteBranch,
  deleted,
  draft,
  ensureIndex,
  fork,
  forgetRequests,
  head,
  history,
  job,
  jobs,
  merge,
  migrate,
  nowait,
  on,
  open,
  pin,
  project,
  purgeBranch,
  put,
  putMany,
  refused,
  remove,
  restoreBranch,
  result,
  rev,
  revisions,
  rows,
  see,
  setRetention,
  settle,
  squash,
  table,
  tables,
  unpin,
  type Step,
} from '../dsl/actions.ts';
import { num, obj, str } from '../dsl/schema.ts';

const articles = obj({ title: str });
const priced = obj({ price: num });
const indexedTags = { ...obj({ name: str }), 'x-indexes': [{ fields: [['name']] }] };

// Paused chains first: a chain before them leaves its engine's worker running.
// Paused (no worker): a Draft job holds a delete; a queued policy run holds neither the delete nor the purge; a queued
// purge holds another purge and a restore.
chain(
  'retention: jobs that hold a delete, a purge and a restore',
  [
    table('articles', articles),
    put('articles', 'welcome', { title: 'Welcome' }),
    commit(),
    fork('campaign', head()),
    setRetention({ keepLast: 1 }, { branch: 'campaign' }),
    on('campaign', nowait(migrate([{ op: 'add', table: 'articles', path: ['summary'], schema: str, default: '' }]))),
    refused('job_pending', undefined, deleteBranch('campaign')),
    settle(),
    on('campaign', commit()),
    jobs('campaign', ['squash']),
    deleteBranch('campaign'),
    nowait(purgeBranch('campaign')),
    refused('job_pending', undefined, nowait(purgeBranch('campaign'))),
    refused('job_pending', undefined, restoreBranch('campaign')),
    settle(),
    deleted([]),
  ],
  { paused: true },
);

chain(
  'retention: a policy queues one keyed run per branch after commits (none under off); a squash cannot be cancelled',
  [
    table('products', priced),
    put('products', 'kettle', { price: 1 }),
    commit({ label: 'first-price' }),
    setRetention({ keepLast: 1 }),
    fork('archive', head()),
    setRetention('off', { branch: 'archive' }),
    ...[2, 3, 4].flatMap((price) => [put('products', 'kettle', { price }), commit({ label: `price-${price}` })]),
    on('archive', put('products', 'kettle', { price: 9 }), commit({ label: 'archived-price' })),
    jobs('main', ['squash']),
    jobs('archive', []),
    put('products', 'toaster', { price: 1 }),
    put('products', 'kettle', { price: 5 }),
    commit({ select: [{ table: 'products', id: 'kettle' }], label: 'kettle-repriced' }),
    nowait(squash({ policy: { keepLast: 2 }, label: 'monthly' })),
    refused('unsupported', undefined, cancel('monthly')),
    settle(),
    jobs('main', []),
    revisions('main', ['kettle-repriced', 'first-price']),
    revisions('archive', ['archived-price']),
  ],
  { paused: true },
);

chain(
  'retention: a deleted branch answers not_found to every call by its name or its revisions; restored, it is as it was',
  [
    table('articles', articles),
    put('articles', 'welcome', { title: 'Welcome' }),
    commit({ label: 'launch' }),
    fork('review', head()),
    on(
      'review',
      table('tags', indexedTags),
      put('tags', 'news', { name: 'News' }),
      commit({ label: 'reviewed' }),
      put('articles', 'welcome', { title: 'Welcome!' }),
      nowait(
        migrate([{ op: 'add', table: 'articles', path: ['summary'], schema: str, default: '' }], {
          label: 'adding-summary',
        }),
      ),
    ),
    pin('reviewed', 'review-done'),
    settle(),
    deleteBranch('review'),
    branches(['main']),
    deleted(['review']),
    refused('not_found', undefined, see(head('review'), 'articles', 'welcome')),
    refused('not_found', undefined, see(rev('reviewed'), 'tags', 'news')),
    refused('not_found', undefined, on('review', put('articles', 'about', { title: 'About' }))),
    refused('not_found', undefined, on('review', commit())),
    refused('not_found', undefined, fork('hotfix', rev('reviewed'))),
    refused('not_found', undefined, merge(head('review'))),
    refused('not_found', undefined, revisions('review')),
    refused('not_found', undefined, job('adding-summary')),
    refused('not_found', undefined, ensureIndex('tags', ['name'])),
    refused('not_found', undefined, pin('reviewed', 'too-late')),
    refused('exists', undefined, fork('review', head())),
    refused('invalid_state', undefined, deleteBranch('main')),
    restoreBranch('review'),
    job('adding-summary', 'done'),
    see(draft('review'), 'articles', 'welcome', { title: 'Welcome!', summary: '' }),
    squash({ dry: true, policy: { keepLast: 1 } }),
  ],
);

chain('retention: a delete with live children is refused naming them; cascade deletes and restores them together', [
  table('articles', articles),
  commit({ label: 'launch' }),
  fork('release', head()),
  fork('abandoned', head('release')),
  deleteBranch('abandoned'),
  fork('hotfix', head('release')),
  fork('patch', head('hotfix')),
  refused('in_use', undefined, deleteBranch('release')),
  deleteBranch('release', { cascade: true }),
  branches(['main']),
  deleted(['abandoned', 'hotfix', 'patch', 'release']),
  refused('invalid_state', undefined, restoreBranch('hotfix')),
  restoreBranch('release', { cascade: true }),
  branches(['hotfix', 'main', 'patch', 'release']),
  deleted(['abandoned']),
  deleteBranch('patch'),
  restoreBranch('patch'),
]);

// A purge leaves nothing of its branches (invariant I9: versions, touches, merge records, the index entry and the
// PostgreSQL index of a table only they had); the parent reads as before (I8).
chain(
  'retention: purge of a branch and its child removes all they wrote; refused while live, without cascade, or named by a request',
  [
    table('articles', articles),
    put('articles', 'welcome', { title: 'Welcome' }),
    commit({ label: 'launch' }),
    fork('campaign', head()),
    fork('campaign-fix', head('campaign')),
    on(
      'campaign',
      table('tags', indexedTags),
      putMany('tags', [
        { id: 'sale', data: { name: 'Sale' } },
        { id: 'spring', data: { name: 'Spring' } },
      ]),
      commit({ label: 'campaign-ready' }),
    ),
    put('articles', 'about', { title: 'About' }),
    commit({ label: 'about-added' }),
    on('campaign', merge(head()), commit()),
    refused('invalid_state', undefined, purgeBranch('campaign', { cascade: true })),
    on(
      'campaign-fix',
      as(
        { request: 'add-summary' },
        migrate([{ op: 'add', table: 'articles', path: ['summary'], schema: str, default: '' }]),
      ),
      put('articles', 'promo', { title: 'Promo', summary: '' }),
    ),
    settle(), // the index build of tags ended: an unfinished one would refuse the purges below job_pending
    deleteBranch('campaign', { cascade: true }),
    refused('in_use', undefined, purgeBranch('campaign')),
    refused('invalid_state', undefined, purgeBranch('campaign', { cascade: true })),
    forgetRequests(),
    purgeBranch('campaign', { cascade: true }),
    deleted([]),
    branches(['main']),
    tables(head(), ['articles']),
    fork('campaign', head()),
  ],
);

// The worked example of the retention policy: seven revisions of main; one pinned; staging forked from the fourth; an
// unsaved edit. Rows: kettle at 1/3/5, toaster at 1/2/3, mixer at 1, blender added at 3 and removed at 5, grill added
// at 5 and removed at 6, lamp at 4/7.
const sevenRevisions: Step[] = [
  table('products', priced),
  putMany('products', [
    { id: 'kettle', data: { price: 1 } },
    { id: 'toaster', data: { price: 1 } },
    { id: 'mixer', data: { price: 1 } },
  ]),
  commit({ label: 'opening' }),
  put('products', 'toaster', { price: 2 }),
  commit({ label: 'toaster-sale' }),
  putMany('products', [
    { id: 'kettle', data: { price: 3 } },
    { id: 'toaster', data: { price: 3 } },
    { id: 'blender', data: { price: 3 } },
  ]),
  commit({ label: 'restock' }),
  put('products', 'lamp', { price: 4 }),
  commit({ label: 'lamp-added' }),
  put('products', 'kettle', { price: 5 }),
  remove('products', 'blender'),
  put('products', 'grill', { price: 5 }),
  commit({ label: 'summer' }),
  remove('products', 'grill'),
  commit({ label: 'grill-recalled' }),
  put('products', 'lamp', { price: 7 }),
  commit({ label: 'autumn' }),
  pin('toaster-sale', 'audit'),
  fork('staging', rev('lamp-added')),
  put('products', 'kettle', { price: 0 }),
];

chain('retention: the dry run names every reason a revision stays; the squash removes exactly the others', [
  ...sevenRevisions,
  fork('outlet', rev('restock')),
  on('outlet', merge(rev('summer')), commit()),
  squash({ dry: true, policy: { keepLast: 1 } }),
  result([
    '?',
    'opening',
    'toaster-sale pin:audit',
    'restock fork:outlet',
    'lamp-added fork:staging',
    'summer merge:outlet',
    'grill-recalled',
    'autumn head last',
  ]),
  refused('invalid_state', undefined, squash({ dry: true })),
  as({ request: 'squash-to-last' }, nowait(squash({ policy: { keepLast: 1 } }))),
  as({ request: 'squash-to-last' }, squash({ policy: { keepLast: 1 } })),
  revisions('main', ['autumn', 'summer', 'lamp-added', 'restock', 'toaster-sale']),
  refused('not_found', undefined, see(rev('grill-recalled'), 'products', 'lamp')),
  see(draft(), 'products', 'kettle', { price: 0 }),
  history(head(), 'products', 'kettle', ['summer changed', 'restock changed', 'toaster-sale added']),
  history(head(), 'products', { rowCounts: true }, [
    'autumn rows 2',
    'summer rows 3',
    'lamp-added rows 1',
    'restock rows 3',
    'toaster-sale added 3',
  ]),
  history(head('staging'), 'products', 'kettle', ['restock changed', 'toaster-sale added']),
  unpin('toaster-sale'),
  deleteBranch('outlet'),
  squash({ dry: true, policy: { keepLast: 1 } }),
  result(['toaster-sale', 'restock fork:outlet', 'lamp-added fork:staging', 'summer merge:outlet', 'autumn head last']),
  squash({ before: 'autumn' }),
  revisions('main', ['autumn', 'summer', 'lamp-added', 'restock']),
]);

// Five versions of a row between two kept revisions: one survives, its `ended` handed over (I1), nothing unseen (I10);
// 1,500 rows written in one revision: the sweep walks more than one chunk.
chain(
  'retention: a squash between kept revisions keeps the one version the later one shows; a big revision is swept whole',
  [
    table('products', priced),
    put('products', 'kettle', { price: 0 }),
    commit({ label: 'opening' }),
    ...[1, 2, 3, 4, 5].flatMap((price) => [put('products', 'kettle', { price }), commit()]),
    put('products', 'sample', { price: 0 }),
    commit(),
    remove('products', 'sample'),
    commit(),
    put('products', 'lamp', { price: 1 }),
    commit({ label: 'lamp-added' }),
    putMany(
      'products',
      Array.from({ length: 1500 }, (_, i) => ({ id: `item-${i}`, data: { price: 1 } })),
    ),
    commit({ label: 'catalog-loaded' }),
    putMany(
      'products',
      Array.from({ length: 1500 }, (_, i) => ({ id: `item-${i}`, data: { price: 2 } })),
    ),
    commit(),
    put('products', 'lamp', { price: 2 }),
    commit({ label: 'latest' }),
    pin('opening', 'first'),
    pin('lamp-added', 'lamp'),
    squash({ before: 'latest' }),
    revisions('main', ['latest', 'lamp-added', 'opening']),
    history(head(), 'products', 'kettle', ['lamp-added changed', 'opening added']),
    unpin('opening'),
    squash({ before: 'latest' }),
    history(head(), 'products', 'kettle', ['lamp-added added']),
  ],
);

// Merges after squashes: every merge after squashes on both sides reads as in a twin that never squashed.
const mergeStory = (squashed: boolean): Step[] => {
  const runs = (...names: string[]) => (squashed ? names.map((b) => on(b, squash({ policy: { keepLast: 1 } }))) : []);
  return [
    table('prices', obj({ net: num, tax: num })),
    put('prices', 'kettle', { net: 0, tax: 0 }),
    commit(),
    fork('shop', head()),
    put('prices', 'kettle', { net: 1, tax: 0 }),
    commit({ label: squashed ? 'net-raised' : 'twin-net-raised' }),
    on('shop', merge(rev(squashed ? 'net-raised' : 'twin-net-raised')), commit()),
    fork('shop-branch', head('shop')),
    put('prices', 'kettle', { net: 0, tax: 1 }),
    commit(),
    on('shop', put('prices', 'toaster', { net: 9, tax: 9 }), commit()),
    ...runs('main', 'shop'),
    on('shop-branch', merge(head())),
    on('shop', merge(head()), commit()),
    merge(head('shop')),
    commit(),
    fork('sibling', head()),
    fork('grandchild', head('sibling')),
    ...['sibling', 'grandchild'].map((b) => on(b, put('prices', 'kettle', { net: 7, tax: 1 }), commit())),
    ...[10, 11, 12].flatMap((tax) => [put('prices', 'kettle', { net: 0, tax }), commit()]),
    ...runs('main'),
    ...['sibling', 'grandchild'].map((b) => on(b, merge(head()))),
  ];
};
void test('retention: merges after squashes read as in a twin project that never squashed', async () => {
  const s = await session({ model: false, project: 'squashed' });
  await s.do(mergeStory(true));
  await s.do(project('twin'), mergeStory(false));
  const everyDraft = async () =>
    Promise.all(['main', 'shop', 'shop-branch', 'sibling', 'grandchild'].map((b) => s.whole(draft(b))));
  const unversioned = (x: unknown) => JSON.stringify(x, (k, v) => (k === 'version' ? undefined : v));
  const twin = unversioned(await everyDraft());
  await s.do(open('squashed'));
  assert.equal(unversioned(await everyDraft()), twin);
  await s.do(
    rows(draft('shop'), 'prices', { kettle: { net: 0, tax: 1 }, toaster: { net: 9, tax: 9 } }),
    rows(draft('shop-branch'), 'prices', { kettle: { net: 0, tax: 1 } }),
  );
  await s.end();
});

// Regression and feature tests (counted apart): coverage gaps, to the end of the file.
// Reads with no DSL action: the policy in force on a branch (its own, else the project's; `off` reads null) and the
// deleted projects.
import { deleteProject } from '../dsl/actions.ts';
void test('retention reads: the policy in force on a branch; deleted projects are listed apart', async () => {
  const s = await session({ model: false });
  const shop = s.side.p;
  await s.do(
    setRetention({ keepLast: 3 }),
    fork('campaign', head()),
    fork('archive', head()),
    setRetention({ keepLast: 1 }, { branch: 'campaign' }),
    setRetention('off', { branch: 'archive' }),
  );
  assert.deepEqual(await shop.retention('main'), { keepLast: 3 });
  assert.deepEqual(await shop.retention('campaign'), { keepLast: 1 });
  assert.equal(await shop.retention('archive'), null);
  await s.do(project('closed-shop'), deleteProject('closed-shop'));
  const named = (ps: { name: string }[]) => ps.map((x) => x.name).filter((n) => n.startsWith(s.side.prefix));
  assert.deepEqual(named(await s.side.e.projects({ deleted: true })), [`${s.side.prefix}closed-shop`]);
  assert.ok(!named(await s.side.e.projects()).includes(`${s.side.prefix}closed-shop`));
});

// A refusal names its first ten subjects: a delete under eleven live branches names the ten forked first.
const forks = Array.from({ length: 11 }, (_, i) => `fork-${String(i + 1).padStart(2, '0')}`);
chain('retention: a delete under eleven live branches is refused naming the first ten', [
  table('articles', articles),
  commit({ label: 'launch' }),
  fork('release', head()),
  ...forks.map((name) => fork(name, head('release'))),
  refused(
    'in_use',
    forks.slice(0, 10).map((id) => ({ table: '#branches', id })),
    deleteBranch('release'),
  ),
]);
