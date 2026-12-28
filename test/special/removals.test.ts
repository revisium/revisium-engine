// Regression and feature tests (counted apart): a removeMany job is one removal, as a removal in the call is. Its
// removed rows are verified page by page (2,000 rows each, in uid order) and its replays remove more, yet restrict, the
// repair cap and each repair hold across all of them, before any row is repaired.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import create, { type Engine, type Plugin, type RowSet } from '@revisium/engine';
import { closeAll, DB, engine, PLUGINS, q, until } from '../harness/db.ts';
import { arr, fieldRef, link, obj, str, tableRef } from '../dsl/schema.ts';

const URL = `${DB}_removals`;
const draft = { branch: 'main', at: 'draft' } as const;
const policy = (to: string, onRemove: string) => link(to, { nullable: true, onRemove });
const opened: Engine[] = [];
afterEach(async () => {
  for (const e of opened.splice(0)) {
    await e.close();
  }
  await closeAll();
});

// The rows a job writes to referring tables (its repairs), and a gate its first page of removals waits at.
type Spy = { repairs: number; gate?: Promise<void>; reached?: () => void };

const spyOn = (spy: Spy, tables: string[]): Plugin => ({
  keyword: 'x-repair-spy',
  async after(ctx, e) {
    if (!ctx.job) {
      return;
    }
    if (e.kind === 'rows' && tables.includes(e.table)) {
      spy.repairs += e.rows.length;
    }
    if (e.kind === 'row' && e.to === null && spy.gate) {
      spy.reached?.();
      await spy.gate;
    }
  },
});

type Project = Awaited<ReturnType<Engine['project']>>;

// A project of authors and the tables that link them; `authors` rows by id, all named after the project.
async function library(name: string, spy: Spy = { repairs: 0 }, more: Plugin[] = []) {
  await engine(URL, { worker: false });
  const e = create(URL, [...PLUGINS, spyOn(spy, ['books', 'reviews']), ...more]) as unknown as Engine;
  opened.push(e);
  const id = `${name}-${process.pid}`;
  await e.createProject(id);
  const p = await e.project(id);
  await p.createTable('main', 'authors', obj({ name: str }));
  await p.createTable('main', 'books', obj({ author: policy('authors', 'clear'), editor: policy('authors', 'clear') }));
  await p.createTable('main', 'reviews', obj({ of: link('authors') }));
  return { p, id, spy };
}

// `ids` as authors, written 500 at a time; returns them in uid order, the order the job's pages take.
async function putAuthors(p: Project, project: string, ids: string[]) {
  for (let i = 0; i < ids.length; i += 500) {
    await p.putMany(
      'main',
      'authors',
      ids.slice(i, i + 500).map((id) => ({ id, data: { name: project } })),
    );
  }
  const rows = await q(`select id from ver where data->>'name' = $1 and id is not null order by uid`, [project], URL);
  return rows.map((r: { id: string }) => r.id);
}

const numbered = (prefix: string, n: number) =>
  Array.from({ length: n }, (_, i) => `${prefix}-${String(i).padStart(4, '0')}`);

async function putBooks(p: Project, authors: string[]) {
  const books = authors.map((a, i) => ({
    id: `book-${String(i).padStart(4, '0')}`,
    data: { author: a, editor: null },
  }));
  for (let i = 0; i < books.length; i += 500) {
    await p.putMany('main', 'books', books.slice(i, i + 500));
  }
}

type Refusal = { code: string; message: string; subjects?: unknown };

const refusalOf = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (e: Refusal) => ({ code: e.code, message: e.message, subjects: e.subjects }),
  );

void test('a removeMany job repairing 550 rows across its pages is too_large, before any row is repaired', async () => {
  const { p, id, spy } = await library('repair-job');
  const byUid = await putAuthors(p, id, numbered('a', 2500));
  await putBooks(p, [...byUid.slice(0, 450), ...byUid.slice(2000, 2100)]);
  const refused = await refusalOf(p.removeMany('main', 'authors', {}, { wait: true }));
  assert.equal(refused?.code, 'too_large');
  assert.match(refused!.message, / 550 rows to repair, over 500$/);
  assert.equal(spy.repairs, 0);
});

void test('a removeMany job whose restrict referrer is on a later page only is in_use, before any row is repaired', async () => {
  const { p, id, spy } = await library('restrict-job');
  const byUid = await putAuthors(p, id, numbered('a', 2500));
  await putBooks(p, byUid.slice(0, 501));
  await p.put('main', 'reviews', 'r1', { of: byUid[2400] });
  const refused = await refusalOf(p.removeMany('main', 'authors', {}, { wait: true }));
  assert.deepEqual(refused, {
    code: 'in_use',
    message: 'authors/a-0000 is linked',
    subjects: [{ table: 'reviews', id: 'r1' }],
  });
  assert.equal(spy.repairs, 0);
});

void test('a survivor linking removed rows on two pages ends as a removal in the call leaves it', async () => {
  const job = await library('two-pages');
  const byUid = await putAuthors(job.p, job.id, numbered('a', 2500));
  await job.p.put('main', 'books', 'both', { author: byUid[0], editor: byUid[2400] });
  await job.p.removeMany('main', 'authors', {}, { wait: true });
  const inline = await library('two-pages-inline');
  await putAuthors(inline.p, inline.id, ['x', 'y']);
  await inline.p.put('main', 'books', 'both', { author: 'x', editor: 'y' });
  await inline.p.removeMany('main', 'authors', { ids: ['x', 'y'] });
  const both = { author: null, editor: null };
  assert.deepEqual((await job.p.get(draft, 'books', 'both'))?.data, both);
  assert.deepEqual((await inline.p.get(draft, 'books', 'both'))?.data, both);
});

// The same referrers, removed in the call (2 rows) and by a job (the same 2 rows and 600 more no row links).
async function bothPaths(name: string, link: (p: Project) => Promise<void>) {
  const refusals = [];
  for (const [path, extra] of [
    ['inline', 0],
    ['job', 600],
  ] as const) {
    const { p, id } = await library(`${name}-${path}`);
    await putAuthors(p, id, ['a-0', 'a-1', ...numbered('z', extra)]);
    await link(p);
    const rows: RowSet = path === 'inline' ? { ids: ['a-0', 'a-1'] } : {};
    refusals.push(await refusalOf(p.removeMany('main', 'authors', rows, { wait: true })));
  }
  return refusals;
}

void test('at the cap, a removeMany in the call and a job refuse with the same error', async () => {
  const [inline, job] = await bothPaths('at-cap', (p) =>
    putBooks(p, [...Array(300).fill('a-0'), ...Array(201).fill('a-1')]),
  );
  assert.equal(inline?.code, 'too_large');
  assert.equal(inline?.message, 'authors/a-0: 501 rows to repair, over 500');
  assert.deepEqual(job, inline);
});

void test('with restrict referrers, a removeMany in the call and a job refuse with the same error', async () => {
  const [inline, job] = await bothPaths('linked', async (p) => {
    await putBooks(p, Array(501).fill('a-0'));
    await p.putMany('main', 'reviews', [
      { id: 'r2', data: { of: 'a-1' } },
      { id: 'r1', data: { of: 'a-1' } },
      { id: 'r0', data: { of: 'a-0' } },
    ]);
  });
  assert.equal(inline?.code, 'in_use');
  assert.deepEqual(job, inline);
});

// A Draft write while the job verifies makes one more row match: its replay removes it, and the cap counts its
// referrer with the 500 repaired before.
void test('a replayed removal that takes a job past the cap refuses the job', async () => {
  let open = () => undefined as void;
  const spy: Spy = { repairs: 0, gate: new Promise<void>((r) => (open = r)) };
  const reached = new Promise<void>((r) => (spy.reached = r));
  const { p, id } = await library('replayed', spy);
  const authors = await putAuthors(p, id, [...numbered('a', 600), 'late']);
  await putBooks(p, [...authors.filter((a) => a !== 'late').slice(0, 500), 'late']);
  await p.put('main', 'authors', 'late', { name: 'kept' });
  const where = { data: { path: 'name', equals: id } };
  const op = (await p.removeMany('main', 'authors', { where }, { wait: false })) as { job: string };
  await reached;
  await p.put('main', 'authors', 'late', { name: id });
  open();
  const refused = await refusalOf(p.waitJob(op.job));
  assert.equal(refused?.code, 'too_large');
  assert.match(refused!.message, / 501 rows to repair, over 500$/);
  assert.equal(spy.repairs, 500, 'the 500 before the replay, in the generation the failed job drops');
  await until('the job is failed', async () => (await p.job(op.job)).state === 'failed');
});

// The referrers of the first 501 linked rows only: here all one row, so a later linked row's referrer goes unnamed.
void test('an in_use refusal reads the referrers of the first 501 linked rows, in the call and in a job alike', async () => {
  const refusals = [];
  const linked = numbered('a', 502);
  for (const [path, extra] of [
    ['inline', 0],
    ['job', 600],
  ] as const) {
    const { p, id } = await library(`first-linked-${path}`);
    await p.createTable('main', 'lists', obj({ of: arr(link('authors')) }));
    await putAuthors(p, id, [...linked, ...numbered('z', extra)]);
    await p.putMany('main', 'lists', [
      { id: 'all', data: { of: linked.slice(0, 501) } },
      { id: 'last', data: { of: [linked[501]] } },
    ]);
    const removal =
      path === 'inline'
        ? p.batch('main', [{ table: 'authors', remove: linked.map((a) => ({ id: a })) }])
        : p.removeMany('main', 'authors', {}, { wait: true });
    refusals.push(await refusalOf(removal));
  }
  const [inline, job] = refusals;
  assert.deepEqual(inline, {
    code: 'in_use',
    message: 'authors/a-0000 is linked',
    subjects: [{ table: 'lists', id: 'all' }],
  });
  assert.deepEqual(job, inline);
});

// Repairs that break their rows refuse naming the first table a removal in the call writes: the one holding the first
// removed row, not the first by name.
void test('a repair that breaks a row refuses naming the same row in the call and in a job', async () => {
  const items = { ...arr(link('authors', { onRemove: 'remove-item' })), minItems: 1 };
  const [inline, job] = await bothPaths('broken', async (p) => {
    await p.createTable('main', 'z_books', obj({ tags: items }));
    await p.createTable('main', 'a_lists', obj({ tags: items }));
    await p.put('main', 'z_books', 'z', { tags: ['a-0'] });
    await p.put('main', 'a_lists', 'l', { tags: ['a-1'] });
  });
  assert.equal(inline?.code, 'invalid_data');
  assert.deepEqual(inline.subjects, [{ table: 'z_books', id: 'z' }]);
  assert.deepEqual(job, inline);
});

// A plan this build did not save (an earlier shape: no removal pass, or no `decided`) fails the job before any step
// of it runs, its generation discarded: nothing is removed or repaired.
void test('a removeMany job whose saved plan is of an earlier shape fails cleanly', async () => {
  const earlier = [
    `jsonb_set(plan::jsonb, '{passes}', (plan::jsonb -> 'passes') - 1)::json`,
    `(plan::jsonb - 'decided')::json`,
  ];
  for (const [i, shape] of earlier.entries()) {
    let rewrite: Promise<unknown> | undefined;
    const stops: Plugin = {
      keyword: 'x-worker-stops',
      async before(ctx, e) {
        if (ctx.job && e.kind === 'row' && e.to === null && !rewrite) {
          rewrite = q(`update job set plan = ${shape} where id = $1`, [ctx.job.id], URL);
          throw new Error('the worker stops');
        }
      },
    };
    const spy: Spy = { repairs: 0 };
    const { p, id } = await library(`earlier-plan-${i}`, spy, [stops]);
    await putAuthors(p, id, numbered('a', 600));
    await putBooks(p, ['a-0000']);
    const refused = await refusalOf(p.removeMany('main', 'authors', {}, { wait: true }));
    await rewrite;
    assert.deepEqual(refused, {
      code: 'invalid_state',
      message: 'a removeMany job saved by an earlier build: run it again',
      subjects: [],
    });
    assert.equal(await p.count(draft, 'authors'), 600);
    assert.equal(spy.repairs, 0);
    for (const e of opened.splice(0)) {
      await e.close();
    }
  }
});

// The read bound follows the kind of removal, not the table's name: rows of a table named `#fields` are rows.
void test('a row removal from a table named #fields reads the referrers of its first 501 linked rows', async () => {
  const { p, id } = await library('named-fields');
  const linked = numbered('a', 502);
  await p.createTable('main', 'lists', obj({ of: arr(link('authors')) }));
  await putAuthors(p, id, linked);
  await p.putMany('main', 'lists', [
    { id: 'all', data: { of: linked.slice(0, 501) } },
    { id: 'last', data: { of: [linked[501]] } },
  ]);
  await p.renameTable('main', 'authors', '#fields');
  const refused = await refusalOf(p.batch('main', [{ table: '#fields', remove: linked.map((a) => ({ id: a })) }]));
  assert.deepEqual(refused, {
    code: 'in_use',
    message: '#fields/a-0000 is linked',
    subjects: [{ table: 'lists', id: 'all' }],
  });
});

// Whether refs checks a removal is the engine's: a plugin setting a field on the event changes nothing.
void test('a plugin marking a removal event does not skip its restrict check', async () => {
  const marks: Plugin = {
    keyword: 'x-marks',
    async before(_ctx, e) {
      Object.assign(e, { checked: true });
    },
  };
  const { p } = await library('marked', undefined, [marks]);
  await p.put('main', 'authors', 'a', { name: 'x' });
  await p.put('main', 'reviews', 'r0', { of: 'a' });
  const refused = await refusalOf(p.remove('main', 'authors', 'a'));
  assert.equal(refused?.code, 'in_use');
});

// A schema change's removed fields: every field's referrers are named, not only those of the first 501 held.
void test('a schema change removing 502 referenced fields names the referrers of all of them', async () => {
  const { p } = await library('fields');
  const fields = numbered('f', 502);
  await p.createTable('main', 'wide', obj(Object.fromEntries(fields.map((f) => [f, str]))));
  await p.createTable('main', 'views', obj({ source: tableRef(), columns: arr(fieldRef('source')) }));
  await p.putMany('main', 'views', [
    { id: 'first', data: { source: 'wide', columns: fields.slice(0, 501) } },
    { id: 'last', data: { source: 'wide', columns: [fields[501]] } },
  ]);
  const refused = await refusalOf(p.setSchema('main', 'wide', obj({ keep: str })));
  assert.equal(refused?.code, 'in_use');
  assert.deepEqual(refused?.subjects, [
    { table: 'views', id: 'first' },
    { table: 'views', id: 'last' },
  ]);
});
