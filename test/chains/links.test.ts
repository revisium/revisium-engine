// Links: the model's default policy (identities, never dangling), then policies, pairs, references, conversions and
// merges with literals.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DB, engine, idle, q, SIDE, until } from '../harness/db.ts';
import { chain, session } from '../dsl/run.ts';
import {
  backlinks,
  batch,
  commit,
  count,
  createSet,
  addToSet,
  dropSet,
  counts,
  deleteTable,
  diff,
  ensureIndex,
  draft,
  fork,
  head,
  history,
  linksFrom,
  merge,
  migrate,
  on,
  patch,
  patchMany,
  put,
  putMany,
  query,
  references,
  refused,
  remove,
  removeMany,
  rename,
  revert,
  renameTable,
  rev,
  rows,
  schema,
  see,
  setSchema,
  table,
} from '../dsl/actions.ts';
import { arr, fieldRef, link, linkPair, num, obj, str, tableRef } from '../dsl/schema.ts';

const nullable = (to: string) => link(to, { nullable: true });
const refs = (kind: 'x-table' | 'x-field', { of, ...o }: { of?: string; onRemove?: string } = {}) =>
  kind === 'x-table' ? tableRef({ nullable: true, ...o }) : fieldRef(of!, { nullable: true, ...o });
const policy = (to: string, onRemove: string) => link(to, { nullable: true, onRemove });
const pair = linkPair(['people', 'firms']);
const named = (ids: string[], key = 'name') => ids.map((id) => ({ id, data: { [key]: id } }));

chain('links: a link follows its row through renames and old revisions; its old id put again is another row', [
  table('users', obj({ name: str })),
  table('docs', obj({ owner: nullable('users'), tags: arr(link('users')) })),
  table('nodes', obj({ next: link('nodes') })),
  putMany('users', named(['ann', 'cid'])),
  refused('dangling_ref', [{ table: 'users', id: 'bea' }], put('docs', 'guide', { owner: 'bea', tags: [] })),
  put('docs', 'guide', { owner: 'ann', tags: ['ann', 'cid', 'ann'] }, { label: 'guide-as-written' }),
  putMany('docs', [
    { id: 'faq', data: { owner: 'cid', tags: [] } },
    { id: 'memo', data: { owner: null, tags: [] } },
  ]),
  putMany('nodes', [
    { id: 'ping', data: { next: 'pong' } },
    { id: 'pong', data: { next: 'ping' } },
  ]), // links within one call
  batch([
    { table: 'docs', put: [{ id: 'notice', data: { owner: 'dee', tags: [] } }] },
    { table: 'users', put: [{ id: 'dee', data: { name: 'Dee' } }] },
  ]), // a link to a row of a later part
  commit({ label: 'before-rename' }),
  rename('users', 'ann', 'bea'),
  see(draft(), 'docs', 'guide', { owner: 'bea', tags: ['bea', 'cid', 'bea'] }),
  refused(
    'conflict',
    [{ table: 'docs', id: 'guide' }],
    put('docs', 'guide', { owner: 'cid', tags: [] }, { expect: 'guide-as-written' }),
  ),
  diff(head(), draft(), ['changed users/bea renamed from ann unmodified']),
  commit({ label: 'after-rename' }),
  put('users', 'ann', { name: 'Bob' }), // the old id: another row, with no referrer
  commit(),
  see(rev('before-rename'), 'docs', 'guide', { owner: 'ann', tags: ['ann', 'cid', 'ann'] }),
  backlinks(rev('before-rename'), 'users', 'ann', [
    { table: 'docs', id: 'guide', path: ['owner'] },
    { table: 'docs', id: 'guide', path: ['tags', '*'] },
  ]),
  backlinks(draft(), 'users', 'ann', []),
  counts(draft(), 'users', 'cid', {}, [
    { table: 'docs', path: ['owner'], rows: 1 },
    { table: 'docs', path: ['tags', '*'], rows: 1 },
  ]),
  linksFrom(draft(), 'docs', 'guide'),
  query(draft(), 'docs', { where: { data: { path: 'owner', equals: 'nobody' } } }, []),
  query(draft(), 'docs', { orderBy: { data: { path: 'owner' } } }, ['guide', 'faq', 'notice', 'memo']),
  count(draft(), 'docs', { data: { path: 'owner', equals: 'cid' } }, 1),
  rename('users', 'cid', 'abe'),
  query(draft(), 'docs', { orderBy: { data: { path: 'owner' } } }, ['faq', 'guide', 'notice', 'memo']),
  patch('docs', 'notice', [{ op: 'replace', path: '/owner', value: 'abe' }]),
  refused('in_use', [{ table: 'docs', id: 'guide' }], remove('users', 'bea')),
  refused('in_use', [{ table: 'docs', id: 'guide' }], removeMany('users', ['bea', 'dee'])),
  refused('in_use', undefined, deleteTable('users')),
  removeMany('nodes', ['ping', 'pong']), // they link each other: both go
  renameTable('users', 'people'),
  schema(draft(), 'docs'),
  commit(),
]);

chain('links: clear and remove-item repair every referrer, repeated items too; restrict and constraints refuse', [
  table('tags', obj({ name: str })),
  table('posts', obj({ main: policy('tags', 'clear'), all: arr(policy('tags', 'remove-item')), keep: link('tags') })),
  refused('invalid_data', undefined, table('refused', obj({ tag: { ...link('tags'), maxLength: 3 } }))),
  refused(
    'dangling_ref',
    [{ table: 'tags', id: 'ghost' }],
    table('refused', obj({ tag: link('tags', { default: 'ghost' }) })),
  ),
  putMany('tags', named(['news', 'tech', 'misc'])),
  put('posts', 'hello', { main: 'news', all: ['news', 'tech', 'news', 'news'], keep: 'misc' }),
  refused('unsupported', undefined, patch('posts', 'hello', [{ op: 'move', from: '/main', path: '/keep' }])),
  removeMany('tags', ['news', 'tech']),
  see(draft(), 'posts', 'hello', { main: null, all: [], keep: 'misc' }),
  refused('in_use', [{ table: 'posts', id: 'hello' }], remove('tags', 'misc')),
]);

chain('links: a pair names a row of one of its tables; one unit in merges and queries', [
  table('people', obj({ name: str })),
  table('firms', obj({ name: str })),
  table('cars', obj({ owner: pair, price: num })),
  putMany('people', named(['ada', 'bob'])),
  putMany('firms', named(['ada', 'acme'])),
  put('cars', 'beetle', { owner: { table: 'people', row: 'ada' }, price: 1 }),
  refused(
    'dangling_ref',
    [{ table: 'cars', id: 'beetle' }],
    put('cars', 'invalid-owner', { owner: { table: 'cars', row: 'beetle' }, price: 1 }),
  ), // k1 exists, but cars is not a table of the pair
  put('cars', 'van', { owner: { table: 'firms', row: 'ada' }, price: 1 }),
  backlinks(draft(), 'firms', 'ada', [{ table: 'cars', id: 'van', path: ['owner', 'row'] }]),
  query(draft(), 'cars', { where: { data: { path: 'owner', equals: { table: 'firms', row: 'ada' } } } }, ['van']),
  commit({ label: 'owned' }),
  fork('side', rev('owned')),
  on('side', put('cars', 'beetle', { owner: { table: 'firms', row: 'ada' }, price: 1 }), commit()),
  put('cars', 'beetle', { owner: { table: 'people', row: 'bob' }, price: 1 }),
  refused('unsupported', undefined, patch('cars', 'beetle', [{ op: 'replace', path: '/owner/row', value: 'ada' }])),
  refused('merge_conflict', [{ table: 'cars', id: 'beetle', path: ['owner'] }], merge(head('side'))),
]);

chain('links: one id made on two branches is two rows (a merge conflict); a link made on one side encodes the other', [
  table('people', obj({ name: str })),
  table('orders', obj({ owner: str })),
  put('people', 'bob', { name: 'Bob' }),
  put('orders', 'first-order', { owner: 'bob' }),
  commit({ label: 'start' }),
  fork('left', rev('start')),
  fork('right', rev('start')),
  on('left', put('people', 'ada', { name: 'left' }), commit()),
  on('right', put('people', 'ada', { name: 'right' }), commit()),
  merge(head('left')),
  refused('merge_conflict', undefined, merge(head('right'))),
  revert(),
  on('left', setSchema('orders', obj({ owner: link('people') })), commit()),
  put('orders', 'second-order', { owner: 'bob' }), // only this side has o2: the merge encodes it too
  merge(head('left')),
  rename('people', 'bob', 'robert'),
  rows(draft(), 'orders', { 'first-order': { owner: 'robert' }, 'second-order': { owner: 'robert' } }),
  commit(),
  setSchema('orders', obj({ owner: str })), // decoded to the names of this moment
  rename('people', 'robert', 'rob'),
  see(draft(), 'orders', 'first-order', { owner: 'robert' }),
]);

chain('references: a table (x-table) and a field (x-field) held by name, stored by identity; removal by policy', [
  table('orders', obj({ price: num, note: str })),
  table('extra', obj({ amount: num })),
  table('views', obj({ target: refs('x-table'), backup: refs('x-table', { onRemove: 'clear' }) })),
  refused(
    'dangling_ref',
    [{ table: '#tables', id: 'missing' }],
    put('views', 'invalid-view', { target: 'missing', backup: null }),
  ),
  table(
    'presets',
    obj({
      table: refs('x-table'),
      key: refs('x-field', { of: 'table' }),
      cols: arr(refs('x-field', { of: 'table', onRemove: 'remove-item' })),
    }),
  ),
  refused(
    'unsupported',
    undefined,
    table('refused', obj({ table: refs('x-table'), field: refs('x-field', { of: 'missing' }) })),
  ),
  putMany('views', [
    { id: 'first-view', data: { target: 'orders', backup: 'extra' } },
    { id: 'second-view', data: { target: 'extra', backup: 'orders' } },
  ]),
  put('presets', 'sales-preset', { table: 'orders', key: 'price', cols: ['note', 'price'] }),
  refused('unsupported', undefined, patch('presets', 'sales-preset', [{ op: 'add', path: '/cols/-', value: 'note' }])),
  refused(
    'unsupported',
    undefined,
    patch('presets', 'sales-preset', [{ op: 'replace', path: '/table', value: 'extra' }]),
  ),
  refused('unsupported', undefined, query(draft(), 'views', { where: { data: { path: 'target', equals: 'orders' } } })),
  commit(),
  renameTable('orders', 'sales'),
  migrate([{ table: 'presets', op: 'move', path: ['table'], to: ['tbl'] }]), // `of` follows the field it names
  see(draft(), 'presets', 'sales-preset', { tbl: 'sales', key: 'price', cols: ['note', 'price'] }),
  linksFrom(draft(), 'presets', 'sales-preset', [
    { path: ['cols', '0'], table: 'sales', id: 'note' },
    { path: ['cols', '1'], table: 'sales', id: 'price' },
    { path: ['key'], table: 'sales', id: 'price' },
    { path: ['tbl'], table: '#tables', id: 'sales' },
  ]),
  references(draft(), 'sales', undefined, [
    { table: 'presets', id: 'sales-preset', path: ['tbl'] },
    { table: 'views', id: 'first-view', path: ['target'] },
    { table: 'views', id: 'second-view', path: ['backup'] },
  ]),
  references(draft(), 'sales', ['note'], [{ table: 'presets', id: 'sales-preset', path: ['cols', '*'] }]),
  commit(),
  refused(
    'in_use',
    [{ table: 'presets', id: 'sales-preset' }],
    migrate([{ table: 'sales', op: 'remove', path: ['price'] }]),
  ),
  migrate([{ table: 'sales', op: 'remove', path: ['note'] }]), // remove-item
  see(draft(), 'presets', 'sales-preset', { tbl: 'sales', key: 'price', cols: ['price'] }),
  commit(),
  refused('in_use', [{ table: 'views', id: 'second-view' }], deleteTable('extra')), // the second view's target restricts
  put('views', 'second-view', { target: 'sales', backup: 'sales' }),
  deleteTable('extra'), // the first view's backup clears
  see(draft(), 'views', 'first-view', { target: 'sales', backup: null }),
  refused(
    'incomplete_selection',
    [
      { table: 'views', id: 'first-view' },
      { table: 'views', id: 'second-view' },
    ],
    commit({ select: [{ table: 'extra' }] }),
  ),
  commit(),
  migrate([{ table: 'sales', op: 'add', path: ['qty'], schema: num, default: 0 }]),
  put('presets', 'qty-preset', { tbl: 'sales', key: 'qty', cols: [] }),
  refused('incomplete_selection', undefined, commit({ select: [{ table: 'presets', id: 'qty-preset' }] })), // qty: not at Head
]);

const linkToUnknownUser = [{ op: 'replace', path: '/owner', value: 'no-such-user' }];
chain('links: a row write checks versions, then existence, then the links it names', [
  table('users', obj({ name: str })),
  table('docs', obj({ owner: nullable('users') })),
  put('users', 'ann', { name: 'Ann' }),
  put('docs', 'guide', { owner: 'ann' }, { label: 'linked-to-ann' }),
  put('docs', 'guide', { owner: null }),
  refused('not_found', [{ table: 'docs', id: 'missing-doc' }], patch('docs', 'missing-doc', linkToUnknownUser)),
  refused(
    'not_found',
    [{ table: 'docs', id: 'missing-doc' }],
    patchMany('docs', ['guide', 'missing-doc'], linkToUnknownUser),
  ),
  refused(
    'conflict',
    [{ table: 'docs', id: 'guide' }],
    patch('docs', 'guide', linkToUnknownUser, { expect: 'linked-to-ann' }),
  ),
  refused(
    'not_found',
    [{ table: 'docs', id: 'missing-doc' }],
    batch([{ table: 'docs', put: [{ id: 'faq', data: { owner: 'no-such-user' } }], remove: [{ id: 'missing-doc' }] }]),
  ),
  refused('dangling_ref', [{ table: 'users', id: 'no-such-user' }], patch('docs', 'guide', linkToUnknownUser)),
]);

const kids = Array.from({ length: 2000 }, (_, i) => ({
  id: `c${String(i).padStart(4, '0')}`,
  data: { parent: 'root' },
}));
const family = { OR: [{ id: { equals: 'root' } }, { data: { path: 'parent', equals: 'root' } }] };
chain('links: a removal of more than 2,000 rows that link each other (a job, in chunks) clears every survivor', [
  table('tree', obj({ parent: policy('tree', 'clear') })),
  put('tree', 'root', { parent: null }),
  putMany('tree', kids.slice(0, 1000)),
  putMany('tree', kids.slice(1000)),
  put('tree', 'orphan', { parent: 'c1999' }),
  refused('too_large', undefined, removeMany('tree', ['root', ...kids.map((k) => k.id)])), // more ids than a call takes
  removeMany('tree', { where: family }),
  rows(draft(), 'tree', { orphan: { parent: null } }),
]);

// Refactoring 02: a link declared on a field checks the values rows already hold; a renamed target writes no referrer.
chain('links: declared on a field, the values rows hold are checked; a renamed target writes no row that links it', [
  table('authors', obj({ name: str })),
  put('authors', 'tolstoy', { name: 'Tolstoy' }),
  table('books', obj({ title: str, author: str })),
  putMany('books', [
    { id: 'war-and-peace', data: { title: 'War and Peace', author: 'tolstoy' } },
    { id: 'the-iliad', data: { title: 'The Iliad', author: 'homer' } },
  ]),
  commit({ label: 'plain-authors' }),
  refused(
    'dangling_ref',
    [{ table: 'authors', id: 'homer' }],
    setSchema('books', obj({ title: str, author: link('authors') })),
  ),
  remove('books', 'the-iliad'),
  setSchema('books', obj({ title: str, author: link('authors') })),
  refused('in_use', undefined, remove('authors', 'tolstoy')),
  commit({ label: 'linked-authors' }),
  rename('authors', 'tolstoy', 'leo-tolstoy'),
  see(draft(), 'books', 'war-and-peace', { title: 'War and Peace', author: 'leo-tolstoy' }),
  history(draft(), 'books', 'war-and-peace', ['linked-authors changed', 'plain-authors added']),
]);

// Regression and feature tests (counted apart): indexes of reverted tables, to the end of the file.
// A revert that removes a table created in the Draft (whole, a selection, a change set dropped with revert) leaves
// no index entry and no engine index of it, whether its index job ran before the revert or runs after it.
const leftovers = (url?: string) =>
  q(
    `select 'idx' as what, name from idx i where not exists (select from ver v where v.uid = i.tbl)
     union all select 'index', c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'revisium' and c.relkind = 'i' and c.relname like 'ix\\_%' and c.relname not in (select name from idx)`,
    [],
    url,
  );
const books = obj({ author: link('authors') });
const reverts = {
  whole: [revert()],
  selected: [revert({ select: [{ table: 'books' }] })],
  'in a change set': [
    createSet('new-books'),
    addToSet('new-books', [{ table: 'books' }]),
    dropSet('new-books', { revert: true }),
  ],
};
for (const [how, steps] of Object.entries(reverts))
  void test(`revert: a Draft table reverted ${how} after its index was built leaves no index`, async () => {
    const s = await session();
    await s.do(table('authors', obj({ name: str })), commit(), table('books', books), ...steps);
    await idle();
    assert.deepEqual(await leftovers(), []);
  });

void test('revert: an index job that runs after the revert of its table builds nothing and leaves no entry', async () => {
  const [url, sideUrl] = [`${DB}_d10`, `${SIDE}_d10`];
  const s = await session({ paused: true, url, model: false });
  await s.do(table('authors', obj({ name: str })), commit());
  const creating = s.side.p.createTable('main', 'books', books); // returns once its index is built or gone
  const registered = () => q(`select job from idx where not ready`, [], sideUrl);
  await until('the index registered', async () => (await registered()).length);
  const [{ job }] = await registered();
  await q(`update job set retry_at = now() + interval '1 hour' where id = $1`, [job], sideUrl);
  await engine(url); // a worker: it runs the revert, not the index job
  await s.do(revert());
  assert.deepEqual(await leftovers(sideUrl), []);
  await q(`update job set retry_at = now() where id = $1`, [job], sideUrl);
  await idle(url);
  await creating;
  assert.deepEqual(await leftovers(sideUrl), []);
  assert.deepEqual(await q(`select state from job where id = $1`, [job], sideUrl), [{ state: 'done' }]);
});

// Coverage gaps: reference refusals the API reaches.
chain('references refused: clear on a non-null link, remove-item off an array; a field with values becoming one', [
  table('authors', obj({ name: str })),
  refused('unsupported', undefined, table('books', obj({ author: link('authors', { onRemove: 'clear' }) }))),
  refused('unsupported', undefined, table('books', obj({ author: policy('authors', 'remove-item') }))),
  table('views', obj({ source: refs('x-table'), column: str })),
  put('views', 'front-page', { source: 'authors', column: 'name' }),
  commit(),
  refused(
    'unsupported',
    undefined,
    setSchema('views', obj({ source: refs('x-table'), column: refs('x-field', { of: 'source' }) })),
  ),
]);

chain('references refused: a removal that would repair more referring rows than one call may (500)', [
  table('authors', obj({ name: str })),
  table('books', obj({ author: policy('authors', 'clear') })),
  put('authors', 'tolstoy', { name: 'Tolstoy' }),
  putMany(
    'books',
    Array.from({ length: 501 }, (_, i) => ({ id: `book-${String(i).padStart(3, '0')}`, data: { author: 'tolstoy' } })),
  ),
  refused('too_large', undefined, remove('authors', 'tolstoy')),
  see(draft(), 'books', 'book-500', { author: 'tolstoy' }),
]);

// A field reference whose field the Draft removed (onRemove clear): committing the table alone would leave the
// referring row, not selected, naming a field the revision does not have.
chain('references: a partial commit of a removed referenced field without the referring row is refused', [
  table('books', obj({ title: str, pages: num })),
  table('views', obj({ source: refs('x-table'), column: refs('x-field', { of: 'source', onRemove: 'clear' }) })),
  put('views', 'by-length', { source: 'books', column: 'pages' }),
  commit(),
  migrate([{ op: 'remove', table: 'books', path: ['pages'] }]),
  see(draft(), 'views', 'by-length', { source: 'books', column: null }),
  refused('incomplete_selection', [{ table: 'views', id: 'by-length' }], commit({ select: [{ table: 'books' }] })),
  commit({ select: [{ table: 'books' }, { table: 'views', id: 'by-length' }] }),
]);

// Paths are arrays: '*' for every item of an array, an index for a concrete position; backlinkCounts
// counts referring rows per field up to `upTo + 1`.
const book = obj({
  author: link('authors'),
  details: obj({ editor: link('authors') }),
  translators: arr(link('authors')),
});
chain('paths: reference paths are arrays; backlinkCounts stops at upTo + 1', [
  table('authors', obj({ name: str })),
  table('books', book),
  putMany('authors', named(['tolstoy', 'garnett', 'maude'])),
  putMany('books', [
    {
      id: 'war-and-peace',
      data: { author: 'tolstoy', details: { editor: 'maude' }, translators: ['garnett', 'maude'] },
    },
    { id: 'anna-karenina', data: { author: 'tolstoy', details: { editor: 'tolstoy' }, translators: ['maude'] } },
    { id: 'resurrection', data: { author: 'tolstoy', details: { editor: 'garnett' }, translators: [] } },
  ]),
  backlinks(draft(), 'authors', 'maude', [
    { table: 'books', id: 'anna-karenina', path: ['translators', '*'] },
    { table: 'books', id: 'war-and-peace', path: ['details', 'editor'] },
    { table: 'books', id: 'war-and-peace', path: ['translators', '*'] },
  ]),
  linksFrom(draft(), 'books', 'war-and-peace', [
    { path: ['author'], table: 'authors', id: 'tolstoy' },
    { path: ['details', 'editor'], table: 'authors', id: 'maude' },
    { path: ['translators', '0'], table: 'authors', id: 'garnett' },
    { path: ['translators', '1'], table: 'authors', id: 'maude' },
  ]),
  counts(draft(), 'authors', 'tolstoy', {}, [
    { table: 'books', path: ['author'], rows: 3 },
    { table: 'books', path: ['details', 'editor'], rows: 1 },
  ]),
  counts(draft(), 'authors', 'tolstoy', { upTo: 5 }, [
    { table: 'books', path: ['author'], rows: 3 },
    { table: 'books', path: ['details', 'editor'], rows: 1 },
  ]),
  counts(draft(), 'authors', 'tolstoy', { upTo: 3 }, [
    { table: 'books', path: ['author'], rows: 3 },
    { table: 'books', path: ['details', 'editor'], rows: 1 },
  ]),
  counts(draft(), 'authors', 'tolstoy', { upTo: 1 }, [
    { table: 'books', path: ['author'], rows: 2 },
    { table: 'books', path: ['details', 'editor'], rows: 1 },
  ]),
]);

void test('paths: history names changed fields as paths', async () => {
  const s = await session();
  const novel = (pages: number, genres: string[]) => ({
    title: 'War and Peace',
    details: { pages, year: 1869 },
    genres,
  });
  await s.do(
    table('novels', obj({ title: str, details: obj({ pages: num, year: num }), genres: arr(str) })),
    put('novels', 'war-and-peace', novel(1225, ['historical'])),
    commit(),
    put('novels', 'war-and-peace', novel(1296, ['historical', 'war'])),
  );
  const draftOfMain = { branch: 'main', at: 'draft' } as const;
  const { items } = await s.side.p.history(draftOfMain, 'novels', { id: 'war-and-peace', fields: true });
  assert.deepEqual(items[0].changedFields, [['details', 'pages'], ['genres']]);
  await s.end();
});

void test('paths: ensureIndex takes a nested path as an array', async () => {
  const s = await session();
  await s.do(
    table('editions', obj({ title: str, printing: obj({ firstYear: num }), formats: arr(str) })),
    commit(),
    ensureIndex('editions', ['printing', 'firstYear']),
    refused('unsupported', undefined, ensureIndex('editions', ['formats', '*'])),
  );
  const keys = await q(`select distinct spec->'fields' as fields from idx where spec::text like '%firstYear%'`);
  assert.deepEqual(keys, [{ fields: [{ path: 'printing.firstYear', type: 'number' }] }]);
  await s.end();
});

// The repair cap counts referring rows, not the references they hold, and a restrict referrer refuses before any count.
const removalProject = async (name: string) => {
  const e = await engine();
  const project = `${name}-${process.pid}`;
  await e.createProject(project);
  const p = await e.project(project);
  await p.createTable('main', 'authors', obj({ name: str }));
  await p.put('main', 'authors', 'tolstoy', { name: 'Tolstoy' });
  await p.createTable('main', 'books', obj({ author: policy('authors', 'clear'), editor: policy('authors', 'clear') }));
  return p;
};
const twiceLinked = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `book-${String(i).padStart(3, '0')}`,
    data: { author: 'tolstoy', editor: 'tolstoy' },
  }));
const draftOf = { branch: 'main', at: 'draft' } as const;

void test('references: a removal repairs 251 referring rows that hold two references each (502 references)', async () => {
  const p = await removalProject('repair-rows');
  await p.putMany('main', 'books', twiceLinked(251));
  await p.remove('main', 'authors', 'tolstoy');
  const book = await p.get(draftOf, 'books', 'book-250');
  assert.deepEqual(book?.data, { author: null, editor: null });
});

void test('references refused: too_large names the referring rows, each counted once', async () => {
  const p = await removalProject('repair-count');
  await p.putMany('main', 'books', twiceLinked(501));
  await assert.rejects(p.remove('main', 'authors', 'tolstoy'), {
    code: 'too_large',
    message: 'authors/tolstoy: 501 rows to repair, over 500',
  });
});

void test('references refused: a restrict referrer refuses in_use however many rows the others would repair', async () => {
  const p = await removalProject('repair-restrict');
  await p.putMany('main', 'books', twiceLinked(501));
  await p.createTable('main', 'reviews', obj({ of: link('authors') }));
  await p.put('main', 'reviews', 'r1', { of: 'tolstoy' });
  await assert.rejects(p.remove('main', 'authors', 'tolstoy'), (e: { code: string; subjects: unknown }) => {
    assert.equal(e.code, 'in_use');
    assert.deepEqual(e.subjects, [{ table: 'reviews', id: 'r1' }]);
    return true;
  });
});

// The cap and the restrict check hold across a whole write: a batch removing two targets repairs at most 500 rows in
// all, and a restrict referrer of either refuses first, whichever comes first in the batch.
type Referrers = { books: number; notes: number; restrict?: 'authors' | 'tags' };
const twoTargets = async (name: string, by: Referrers) => {
  const p = await removalProject(name);
  await p.createTable('main', 'tags', obj({ name: str }));
  await p.put('main', 'tags', 'sf', { name: 'SF' });
  await p.createTable('main', 'notes', obj({ tag: by.restrict === 'tags' ? link('tags') : policy('tags', 'clear') }));
  await p.createTable('main', 'reviews', obj({ author: link('authors') }));
  await p.putMany('main', 'books', twiceLinked(by.books));
  const notes = Array.from({ length: by.notes }, (_, i) => ({
    id: `note-${String(i).padStart(3, '0')}`,
    data: { tag: 'sf' },
  }));
  await p.putMany('main', 'notes', notes);
  if (by.restrict === 'authors') await p.put('main', 'reviews', 'review-0', { author: 'tolstoy' });
  return p;
};
const removals = {
  authors: { table: 'authors', remove: [{ id: 'tolstoy' }] },
  tags: { table: 'tags', remove: [{ id: 'sf' }] },
};
const orders = [
  {
    order: 'authors first',
    changes: [removals.authors, removals.tags],
    restricted: { books: 501, notes: 1, restrict: 'tags' },
  },
  {
    order: 'tags first',
    changes: [removals.tags, removals.authors],
    restricted: { books: 0, notes: 501, restrict: 'authors' },
  },
] as const;

for (const { order, changes, restricted } of orders) {
  const key = order.split(' ')[0];
  void test(`references refused: a batch repairing 300 rows for each of two targets is too_large (${order})`, async () => {
    const p = await twoTargets(`repair-batch-${key}`, { books: 300, notes: 300 });
    await assert.rejects(p.batch('main', [...changes]), (e: { code: string; message: string }) => {
      assert.equal(e.code, 'too_large');
      assert.match(e.message, / 600 rows to repair, over 500$/);
      return true;
    });
  });

  void test(`references refused: a batch whose second target has a restrict referrer is in_use (${order})`, async () => {
    const p = await twoTargets(`restrict-batch-${key}`, restricted);
    const by =
      restricted.restrict === 'tags' ? { table: 'notes', id: 'note-000' } : { table: 'reviews', id: 'review-0' };
    await assert.rejects(p.batch('main', [...changes]), (e: { code: string; subjects: unknown }) => {
      assert.equal(e.code, 'in_use');
      assert.deepEqual(e.subjects, [by]);
      return true;
    });
  });
}
