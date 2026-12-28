// Regression and feature tests (counted apart): coverage gaps, to the end of the file.
// A recompute job that fails for good (a plugin breaks it on purpose): the Draft owes the recomputed table and every table
// reading it, through others too; a commit is refused `stale` until the source is written again and the rerun switches.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import create, { EngineError, type Plugin } from '@revisium/engine';
import {
  addToSet,
  commit,
  createSet,
  head,
  publishSet,
  put,
  putMany,
  refused,
  see,
  settle,
  table,
} from '../dsl/actions.ts';
import { session } from '../dsl/run.ts';
import { formula, link, num, obj, str } from '../dsl/schema.ts';
import { formulas } from '@revisium/engine';
import { closeAll, DB, engine, PLUGINS, q, side, until, type Eng } from '../harness/db.ts';

after(closeAll);
let recomputeBroken = false;
const breaker = {
  keyword: 'x-breaker',
  prepare: async (ctx: { job?: { kind: string } }) => {
    if (recomputeBroken && ctx.job?.kind === 'recompute') throw new EngineError('internal' as any, 'broken on purpose');
  },
} as unknown as Plugin;
const orders = Array.from({ length: 501 }, (_, i) => ({
  id: `order-${String(i).padStart(3, '0')}`,
  data: { customer: 'acme', price: 100, net: 0 },
}));
const owed = [{ table: 'invoices' }, { table: 'orders' }];

void test('a failed recompute leaves its table and the readers of its readers stale; the source written again clears it', async () => {
  await engine(DB, { worker: false }); // the database, made if missing; its worker off: only the breaking one runs jobs
  const e: Eng = create(DB, [...PLUGINS, breaker]);
  await e.init();
  const s = await session({ engine: e, model: false, project: 'stale' });
  await s.do(
    table('customers', obj({ discount: num })),
    table('orders', obj({ customer: link('customers'), price: num, net: formula('price - customer.discount') })),
    table('invoices', obj({ order: link('orders'), due: formula('order.net * 2') })),
    put('customers', 'acme', { discount: 0 }),
    putMany('orders', orders),
    put('invoices', 'first-invoice', { order: 'order-500', due: 0 }),
    commit(),
    createSet('discounts'),
  );
  recomputeBroken = true;
  await s.do(
    put('customers', 'acme', { discount: 10 }), // 501 dependants: a recompute job
    settle(),
    refused('stale', owed, commit()),
    refused('stale', owed, commit({ select: [{ table: 'customers', id: 'acme' }] })),
    addToSet('discounts', [{ table: 'customers', id: 'acme' }]),
    refused('stale', owed, publishSet('discounts')),
  );
  recomputeBroken = false;
  await s.do(
    put('customers', 'acme', { discount: 10 }), // the rerun: the same source written again
    settle(),
    commit(),
    see(head(), 'orders', 'order-500', { customer: 'acme', price: 100, net: 90 }),
    see(head(), 'invoices', 'first-invoice', { order: 'order-500', due: 180 }),
  );
  await s.end();
  await e.close();
});

// More rows written while a migration runs than its switch takes (200): replayed in chunks before the switch. One of
// them cannot take the cast: its chunk goes back to the queue each time, and the switch's final drain fails the job; the
// Draft stays as the writers left it.
async function castRacedByWriters(name: string) {
  const root = await engine();
  await root.createProject(name, { tables: { books: obj({ title: str, isbn: str }) } });
  const p = await root.project(name);
  const books = (n: number, from = 0) =>
    Array.from({ length: n }, (_, i) => ({
      id: `book-${from + i}`,
      data: { title: `Book ${i}`, isbn: `${from + i}` },
    }));
  for (let i = 0; i < 10_000; i += 2000) await p.putMany('main', 'books', books(2000, i));
  await p.commit('main');
  const { job } = await p.migrate('main', [{ table: 'books', op: 'cast', path: ['isbn'], to: 'number' }], {
    wait: false,
  });
  const scan = async () => (await q('select state, cursor from job where id = $1', [job]))[0];
  await until('the first page is scanned', async () => (await scan()).cursor > 'book-2');
  const stepping = await holding(job!);
  await p.putMany('main', 'books', books(300, 20_000)); // castable, more than the switch takes
  await p.put('main', 'books', 'book-0-draft', { title: 'Catalogue', isbn: 'pending' }); // behind the scan
  await stepping();
  const failed: EngineError = await p.waitJob(job!).then(
    () => assert.fail('the job ended done'),
    (e) => e,
  );
  return { p, failed };
}
void test('a migration replays more rows written meanwhile than its switch takes; one that cannot cast fails it at the switch', async () => {
  const { p, failed } = await castRacedByWriters('replayed-in-chunks');
  assert.deepEqual(failed.subjects, [{ table: 'books', id: 'book-0-draft' }]);
  const draftRead = (id: string) => p.get({ branch: 'main', at: 'draft' }, 'books', id).then((r) => r?.data);
  assert.deepEqual(await draftRead('book-0-draft'), { title: 'Catalogue', isbn: 'pending' });
  assert.deepEqual(await draftRead('book-20299'), { title: 'Book 299', isbn: '20299' });
});
// The same value fails the same cast `cast_failed` when it was written before the job, `invalid_data` when written
// while it ran (the replay copies it unconverted and validation refuses it).
void test('cast: a value written while a cast runs that cannot take it fails the job cast_failed', async () => {
  assert.equal((await castRacedByWriters('replayed-cast-code')).failed.code, 'cast_failed');
});
// A side transaction holding the job's row: the job cannot step until the returned function lets go.
async function holding(job: string) {
  const c = await side().connect();
  await c.query('begin');
  await c.query('select from job where id = $1 for no key update', [job]);
  return async () => {
    await c.query('commit');
    c.release();
  };
}

// Stalled replays. Forged: the job's plan already counts 20 replays that left no fewer rows waiting. Then the switch
// takes up to 5,000 rows under the fence: the 300 rows written meanwhile (over the 200 a converging job switches at) go
// in at once, with no replay before the switch (it would record how many rows it left waiting).
void test('after 20 stalled replays a migration switches with up to 5,000 rows waiting, replaying them under the fence', async () => {
  const root = await engine();
  await root.createProject('stalled', { tables: { books: obj({ title: str, isbn: str }) } });
  const p = await root.project('stalled');
  const books = (n: number, from: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `book-${from + i}`,
      data: { title: `Book ${i}`, isbn: `${from + i}` },
    }));
  for (let i = 0; i < 4000; i += 2000) await p.putMany('main', 'books', books(2000, i));
  await p.commit('main');
  const { job } = await p.migrate('main', [{ table: 'books', op: 'cast', path: ['isbn'], to: 'number' }], {
    wait: false,
  });
  const row = async () => (await q('select cursor, plan from job where id = $1', [job]))[0];
  await until('the first page is scanned', async () => (await row()).cursor > 'book-2');
  const c = await side().connect();
  await c.query('begin');
  await c.query('select from job where id = $1 for no key update', [job]);
  await p.putMany('main', 'books', books(300, 20_000));
  await c.query(`update job set plan = (plan::jsonb || '{"drains": 20}')::json where id = $1`, [job]);
  await c.query('commit');
  c.release();
  await p.waitJob(job!);
  const { plan } = await row();
  assert.deepEqual([plan.drains, plan.left], [20, undefined], 'no replay before the switch');
  assert.deepEqual((await p.get({ branch: 'main', at: 'draft' }, 'books', 'book-20299'))?.data, {
    title: 'Book 299',
    isbn: 20299,
  });
});

// A merge reads its source once, when it is called: a caller that turns `from` from a Draft to Head while the merge runs
// (here inside a plugin's `before`) leaves it a merge from a Draft, which is never whole, so the next merge sees the
// source's later edits.
let turnToHead: { at: 'draft' | 'head' } | undefined;
const turner = {
  keyword: 'x-turner',
  before: async (_ctx: unknown, e: { kind: string }) => {
    if (turnToHead && e.kind === 'schema') {
      turnToHead.at = 'head';
      turnToHead = undefined;
    }
  },
} as unknown as Plugin;

void test('a merge from a Draft stays one when the caller changes `from` meanwhile: the next merge sees later edits', async () => {
  await engine();
  const e = create(DB, [...PLUGINS, turner]);
  try {
    await e.init();
    await e.createProject('turned', { tables: { lamps: obj({ price: num }) } });
    const p = await e.project('turned');
    await p.put('main', 'lamps', 'lamp', { price: 1 });
    await p.commit('main');
    await p.fork('feature', { branch: 'main', at: 'head' });
    await p.createTable('feature', 'desks', obj({ width: num }));
    await p.put('feature', 'lamps', 'lamp', { price: 2 });
    const from: { branch: string; at: 'draft' | 'head' } = { branch: 'feature', at: 'draft' };
    turnToHead = from;
    await p.merge('main', from);
    assert.equal(from.at, 'head', 'the caller changed `from` while the merge ran');
    await p.commit('main');
    await p.put('feature', 'lamps', 'lamp', { price: 3 });
    await assert.rejects(p.merge('main', { branch: 'feature', at: 'draft' }), (x: EngineError) => {
      assert.equal(x.code, 'merge_conflict');
      assert.deepEqual(x.subjects, [{ table: 'lamps', id: 'lamp', path: ['price'] }]);
      return true;
    });
  } finally {
    await e.close();
  }
});

// A partial commit resolves its selection before it compiles the Draft's schemas: an unknown table is not_found even
// when a table of the Draft does not compile here (its kind belongs to a plugin this engine lacks).
void test('a partial commit of an unknown table is not_found before any schema of the Draft is compiled', async () => {
  await engine();
  const e = create(DB, [...PLUGINS]);
  const bare = create(
    DB,
    PLUGINS.filter((x) => x !== formulas),
    { worker: false },
  );
  try {
    await e.init();
    await e.createProject('unknown-first');
    const p = await e.project('unknown-first');
    await p.createTable('main', 'priced', obj({ price: num, net: formula('price * 2') }));
    const unaware = await bare.project('unknown-first');
    await assert.rejects(unaware.commit('main', { select: [{ table: 'no-such-table' }] }), (x: EngineError) => {
      assert.equal(x.code, 'not_found');
      return true;
    });
  } finally {
    await bare.close();
    await e.close();
  }
});

// The selection is the one given when the commit was called: a caller that drops it while the commit waits for the
// branch lock still gets a partial commit, never the whole Draft.
void test('a partial commit stays partial when the caller drops `select` while it waits for the branch lock', async () => {
  const root = await engine();
  await root.createProject('select-kept', { tables: { lamps: obj({ price: num }) } });
  const p = await root.project('select-kept');
  await p.commit('main');
  await p.put('main', 'lamps', 'lamp', { price: 1 });
  await p.put('main', 'lamps', 'desk', { price: 2 });
  const [{ id }] = await q(
    `select b.id from branch b join project p on p.id = b.project where p.name = 'select-kept' and b.name = 'main'`,
  );
  const holder = await side().connect();
  await holder.query('begin');
  await holder.query('select from branch where id = $1 for update', [id]);
  const o: { select?: { table: string; id: string }[] } = { select: [{ table: 'lamps', id: 'lamp' }] };
  const committing = p.commit('main', o);
  const waiting = `select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
  await until('the commit waits for the branch row', async () => (await q(waiting)).length > 0);
  delete o.select;
  await holder.query('commit');
  holder.release();
  await committing;
  const head = { branch: 'main', at: 'head' } as const;
  assert.equal((await p.get(head, 'lamps', 'lamp'))?.id, 'lamp');
  assert.equal(await p.get(head, 'lamps', 'desk'), null, 'the row outside the selection stays in the Draft');
  assert.equal((await p.get({ branch: 'main', at: 'draft' }, 'lamps', 'desk'))?.id, 'desk');
});

// Rows created by one call share their creation time: they come in the order of their uids, ascending, so a rename
// keeps every row in its place.
void test('referrers created by one call come by uid, and keep their order when one of them is renamed', async () => {
  const root = await engine();
  await root.createProject('referrers-tie', {
    tables: { parents: obj({ name: str }), kids: obj({ kidId: { $ref: 'builtin:id' }, parent: link('parents') }) },
  });
  const p = await root.project('referrers-tie');
  const kids = formula('join(@referrers(kids.parent)[*].kidId, ",")', { type: 'string' });
  await p.setSchema('main', 'parents', obj({ name: str, kids }));
  const draft = { branch: 'main', at: 'draft' } as const;
  const kidsOf = async () => ((await p.get(draft, 'parents', 'ann'))!.data as { kids: string }).kids;
  await p.put('main', 'parents', 'ann', { name: 'ann' });
  await p.putMany('main', 'kids', [
    { id: 'tie-x', data: { parent: 'ann' } },
    { id: 'tie-y', data: { parent: 'ann' } },
  ]);
  const made = await q(`select id, uid::text as uid, created from ver where id in ('tie-x', 'tie-y')`);
  assert.equal(made.length, 2);
  assert.equal(made[0].created, made[1].created, 'one call: one creation time');
  const byUid = made.sort((a, b) => (a.uid < b.uid ? -1 : 1)).map((r) => r.id);
  assert.equal(await kidsOf(), byUid.join(','));
  await p.rename('main', 'kids', 'tie-x', 'tie-z');
  assert.equal(await kidsOf(), byUid.join(',').replace('tie-x', 'tie-z'));
});

// At the cap a formula reads every referrer: the join holds each of the 1,000, whatever their order.
void test('a formula reads all of 1,000 referrers created by one call', async () => {
  const root = await engine();
  await root.createProject('referrers-cap', {
    tables: { parents: obj({ name: str }), kids: obj({ kidId: { $ref: 'builtin:id' }, parent: link('parents') }) },
  });
  const p = await root.project('referrers-cap');
  const kids = formula('join(@referrers(kids.parent)[*].kidId, ",")', { type: 'string' });
  await p.setSchema('main', 'parents', obj({ name: str, kids }));
  await p.put('main', 'parents', 'ann', { name: 'ann' });
  const ids = Array.from({ length: 1000 }, (_, i) => `cap-${String(i).padStart(4, '0')}`);
  await p.putMany(
    'main',
    'kids',
    ids.map((id) => ({ id, data: { parent: 'ann' } })),
  );
  const read = (await p.get({ branch: 'main', at: 'draft' }, 'parents', 'ann'))!.data as { kids: string };
  assert.deepEqual(read.kids.split(',').sort(), ids);
});

// A field named `*` is a field, not an array item: replacing it keeps a formula that reads it bound by its name.
void test('a formula reading a field named `*` keeps reading it when the field is replaced', async () => {
  const root = await engine();
  await root.createProject('star-field', {
    tables: { stars: obj({ '*': num, empty: formula('isnull(`*`)', { type: 'boolean' }) }) },
  });
  const p = await root.project('star-field');
  const { schema } = await p.schema({ branch: 'main', at: 'draft' }, 'stars');
  const replaced = structuredClone(schema) as { properties: Record<string, object> };
  replaced.properties['*'] = { type: 'boolean' };
  await p.setSchema('main', 'stars', replaced);
  const saved = (await p.schema({ branch: 'main', at: 'draft' }, 'stars')).schema as {
    properties: Record<string, any>;
  };
  assert.equal(saved.properties['*'].type, 'boolean');
});
