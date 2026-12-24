// Regression and feature tests (counted apart): error codes, the whole file.
// Error codes: one refusal per situation, its users or its things as subjects; and the order of
// refusals: expected versions, then existence, then validity.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import create from '@revisium/engine';
import { DB, engine, PLUGINS } from '../harness/db.ts';
import {
  as,
  batch,
  commit,
  copy,
  createSet,
  addToSet,
  def,
  deleteBranch,
  deleteDef,
  deleteTable,
  draft,
  fork,
  head,
  migrate,
  nowait,
  on,
  patch,
  project,
  publishSet,
  purgeBranch,
  put,
  putMany,
  refused,
  remove,
  rename,
  settle,
  squash,
  table,
} from '../dsl/actions.ts';
import { chain } from '../dsl/run.ts';
import { arr, fieldRef as refTo, formula, link, num, obj, str, tableRef as tableName, use } from '../dsl/schema.ts';

const fieldRef = (of: string) => refTo(of, { nullable: true });
const tableRef = tableName({ nullable: true });

chain('codes: conflict is concurrency only; a taken name or id is exists; a set member is exists', [
  table('notes', obj({ text: str })),
  put('notes', 'first', { text: 'a' }, { label: 'read' }),
  put('notes', 'first', { text: 'b' }),
  refused('conflict', [{ table: 'notes', id: 'first' }], put('notes', 'first', { text: 'c' }, { expect: 'read' })),
  as({ request: 'once' }, put('notes', 'second', { text: 'a' })),
  refused('conflict', undefined, as({ request: 'once' }, put('notes', 'second', { text: 'b' }))),
  refused('exists', [{ table: 'notes' }], table('notes', obj({ text: str }))),
  refused('exists', [{ table: 'notes', id: 'second' }], copy('notes', 'first', 'second')),
  refused('exists', undefined, rename('notes', 'first', 'second')),
  refused(
    'exists',
    [{ table: 'notes' }],
    putMany('notes', [
      { id: 'twice', data: { text: 'a' } },
      { id: 'twice', data: { text: 'b' } },
    ]),
  ),
  def('Money', obj({ amount: num })),
  refused('exists', [{ table: 'project:Money' }], def('Money', obj({ amount: num }))),
  commit(),
  fork('feature', head()),
  refused('exists', undefined, fork('feature', head())),
  refused('unsupported', undefined, fork('feature', draft())), // rule 16: "from a Draft" before "name taken"
  put('notes', 'first', { text: 'c' }),
  createSet('one'),
  createSet('two'),
  refused('exists', undefined, createSet('one')),
  addToSet('one', [{ table: 'notes', id: 'first' }]),
  refused('exists', [{ table: 'notes', id: 'first' }], addToSet('two', [{ table: 'notes', id: 'first' }])),
  refused('no_changes', undefined, publishSet('two')), // nothing to publish
  project('second-project'),
  refused('exists', undefined, project('second-project')),
]);

chain('codes: a removal of something others use is in_use, its users as subjects', [
  def('Money', obj({ amount: num })),
  table('products', obj({ price: use('Money'), name: str, stock: num, value: formula('stock * 2') })),
  table('orders', obj({ product: link('products') })),
  table('views', obj({ target: tableRef })),
  put('products', 'hat', { price: { amount: 1 }, name: 'Hat', stock: 1 }),
  put('orders', 'first', { product: 'hat' }),
  put('views', 'board', { target: 'orders' }),
  commit(),
  refused('in_use', [{ table: 'products' }], deleteDef('Money')),
  refused('in_use', [{ table: 'orders' }], deleteTable('products')),
  refused('in_use', [{ table: 'orders', id: 'first' }], remove('products', 'hat')),
  refused('in_use', [{ table: 'views', id: 'board' }], deleteTable('orders')), // a table reference restricts
  refused(
    'in_use',
    [{ table: 'products', path: ['value'] }],
    migrate([{ table: 'products', op: 'remove', path: ['stock'] }]),
  ),
  fork('release', head()),
  fork('hotfix', head('release')),
  refused('in_use', [{ table: '#branches', id: 'hotfix' }], deleteBranch('release')),
]);

const indexed = { ...obj({ name: str, serial: num }), 'x-indexes': [{ fields: [['serial']] }] };
chain('codes: a field an index names is in use', [
  table('items', indexed),
  refused('in_use', [{ table: 'items' }], migrate([{ table: 'items', op: 'remove', path: ['serial'] }])),
]);

const many = Array.from({ length: 2001 }, (_, i) => ({ id: `row-${i}`, data: { text: 'a' } }));
chain('codes: a cap is too_large, a state invalid_state, a form never supported unsupported', [
  table('notes', obj({ text: str })),
  refused('too_large', undefined, batch([{ table: 'notes', put: many }])),
  refused('too_large', undefined, putMany('notes', many)), // the batch cap
  refused('invalid_state', undefined, deleteBranch('main')),
  refused('invalid_state', undefined, squash({ dry: true })), // no policy in force and none given
  commit(),
  fork('review', head()),
  refused('invalid_state', undefined, purgeBranch('review')), // live
  put('notes', 'first', { text: 'a' }),
  refused('unsupported', undefined, patch('notes', 'first', [{ op: 'copy', from: '/text', path: '/text' }])),
]);

chain('codes: every reference to nothing is dangling_ref (a row, a table, a field, a definition)', [
  table('people', obj({ name: str })),
  table('orders', obj({ owner: link('people') })),
  refused('dangling_ref', [{ table: 'people', id: 'bea' }], put('orders', 'first', { owner: 'bea' })),
  refused('dangling_ref', [{ table: 'missing' }], table('refused', obj({ owner: link('missing') }))),
  refused('dangling_ref', [{ table: 'project:Missing' }], table('refused', obj({ price: use('Missing') }))),
  table('presets', obj({ table: tableRef, key: fieldRef('table'), cols: arr(fieldRef('table')) })),
  refused(
    'dangling_ref',
    [{ table: 'people', path: ['age'] }], // a field as `path`
    put('presets', 'first', { table: 'people', key: 'age', cols: [] }),
  ),
  refused(
    'dangling_ref',
    [{ table: '#tables', id: 'gone' }],
    put('presets', 'first', { table: 'gone', key: null, cols: [] }),
  ),
]);

chain(
  'codes: a running migration is job_pending; the Draft holding one is migration_pending',
  [
    table('notes', obj({ text: str })),
    commit(),
    nowait(migrate([{ table: 'notes', op: 'add', path: ['size'], schema: num, default: 0 }])),
    refused(
      'job_pending',
      undefined,
      migrate([{ table: 'notes', op: 'add', path: ['tag'], schema: str, default: '' }]),
    ),
    settle(),
    refused(
      'migration_pending',
      undefined,
      migrate([{ table: 'notes', op: 'add', path: ['tag'], schema: str, default: '' }]),
    ),
  ],
  { paused: true },
);

chain('rule 16: versions, then existence, then validity, for every write kind', [
  table('people', obj({ name: str })),
  table('docs', obj({ owner: link('people') })),
  put('people', 'ann', { name: 'Ann' }, { label: 'ann' }),
  put('people', 'bob', { name: 'Bob' }),
  put('docs', 'guide', { owner: 'ann' }),
  put('people', 'ann', { name: 'Anna' }),
  refused('conflict', undefined, put('people', 'ann', { name: 1 }, { expect: 'ann' })),
  refused('conflict', undefined, rename('people', 'ann', 'bob', { expect: 'ann' })),
  refused('conflict', undefined, remove('people', 'ann', { expect: 'ann' })), // linked by guide
  refused(
    'conflict',
    undefined,
    batch([
      {
        table: 'people',
        put: [
          { id: 'ann', data: { name: 1 }, expect: 'ann' },
          { id: 'ann', data: { name: 2 } },
        ],
      },
    ]),
  ),
  refused(
    'exists',
    undefined,
    batch([
      {
        table: 'people',
        put: [
          { id: 'eve', data: { name: 1 } },
          { id: 'eve', data: {} },
        ],
      },
    ]),
  ),
  refused(
    'not_found',
    undefined,
    batch([{ table: 'people', put: [{ id: 'eve', data: { name: 1 } }], remove: [{ id: 'nobody' }] }]),
  ),
  refused('not_found', undefined, patch('people', 'nobody', [{ op: 'replace', path: '/name', value: 1 }])),
  refused('not_found', undefined, copy('people', 'nobody', 'bob')),
  refused('not_found', undefined, on('nowhere', put('people', 'eve', { name: 1 }))),
]);

// A job that fails on an error that is not a refusal reads `internal` (after its retries).
void test('codes: a job failing on a non-engine error reads error.code internal', async () => {
  const boom = {
    keyword: 'x-boom',
    async prepare(_: unknown, e: { kind: string; rows?: { data: any }[] }) {
      if (e.kind === 'rows' && e.rows?.some((r) => r.data?.boom)) throw new Error('boom');
    },
  };
  const url = `${DB}_internal`; // a database of its own: no other engine's worker takes the job
  await engine(url, { worker: false }); // made and initialised
  const e = create(url, [...PLUGINS, boom]);
  await e.createProject('internal-error');
  const p = await e.project('internal-error');
  await p.createTable('main', 'flags', obj({ boom: { type: 'boolean' } }));
  const ids = Array.from({ length: 501 }, (_, i) => `flag-${i}`); // over BULK: a job
  await p.putMany(
    'main',
    'flags',
    ids.map((id) => ({ id, data: { boom: false } })),
  );
  const set = [{ op: 'replace' as const, path: '/boom', value: true }];
  const op = await p.patchMany('main', 'flags', { ids }, set, { wait: false });
  await assert.rejects(p.waitJob(op.job!), { message: 'boom' });
  assert.equal((await p.job(op.job!))?.error?.code, 'internal');
  await e.close();
});

chain(
  'codes: a path given as a string, where a list of names belongs, is invalid_data',
  [
    table('notes', obj({ text: str })),
    put('notes', 'first', { text: 'a' }),
    refused('invalid_data', undefined, migrate([{ table: 'notes', op: 'remove', path: 'text' }])),
    refused('invalid_data', undefined, migrate([{ table: 'notes', op: 'move', path: ['text'], to: 'body' }])),
    refused('invalid_data', undefined, migrate([{ table: 'notes', op: 'add', path: 'size', schema: num }])),
    refused('invalid_data', undefined, commit({ select: [{ table: 'notes', id: 'first', path: 'text' as never }] })),
    createSet('picked'),
    refused('invalid_data', undefined, addToSet('picked', [{ table: 'notes', id: 'first', path: 'text' as never }])),
  ],
  { model: false }, // the model reads paths as lists
);
