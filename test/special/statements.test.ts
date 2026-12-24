// Statements and timing: a write reads the catalog once per transaction and never a catalog an earlier transaction
// read; a commit costs the same after a long history (wall clock, local: TIME_FACTOR widens the bound).
import assert from 'node:assert/strict';
import pg from 'pg';
import { after, test } from 'node:test';
import { closeAll, DB, engine, SLACK } from '../harness/db.ts';
import { link, num, obj, str } from '../dsl/schema.ts';

after(closeAll);
const draft = { branch: 'main', at: 'draft' } as const;
const CATALOG_READ = `v.tbl::text = '00000000-0000-0000-0000-000000000000'`;
const reads = { on: false, n: 0 };
const send = pg.Client.prototype.query as (...a: any[]) => any;
pg.Client.prototype.query = function (this: pg.Client, ...a: any[]) {
  const text: string = typeof a[0] === 'string' ? a[0] : (a[0]?.text ?? '');
  if (reads.on && text.includes(CATALOG_READ)) reads.n++;
  return send.apply(this, a);
} as any;
async function catalogReads(fn: () => Promise<unknown>) {
  Object.assign(reads, { on: true, n: 0 });
  await fn().finally(() => (reads.on = false));
  return reads.n;
}

void test('a write reads the catalog once; a schema another engine changed meanwhile is read anew', async () => {
  const writer = await engine(DB, { worker: false });
  const other = await engine(); // its own pool and worker
  await writer.createTable('main', 'authors', obj({ name: str }));
  await writer.createTable('main', 'books', obj({ title: str, author: link('authors') }));
  await writer.put('main', 'authors', 'tolstoy', { name: 'Leo Tolstoy' });
  const put = () => writer.put('main', 'books', 'war-and-peace', { title: 'War and Peace', author: 'tolstoy' });
  assert.equal(await catalogReads(put), 1);
  await other.migrate('main', [{ table: 'books', op: 'add', path: ['pages'], schema: num, default: 0 }]);
  for (let i = 0; i < 5; i++)
    // on every pooled client of the writer
    await writer.put('main', 'books', `book-${i}`, { title: 'A book', author: 'tolstoy', pages: 100 });
  assert.equal(((await writer.get(draft, 'books', 'book-4'))!.data as any).pages, 100);
});

void test('timing: a commit after 400 revisions costs what one after 20 does (measured in turns, so load weighs on both)', async () => {
  const root = await engine();
  const counter = async (name: string, revisions: number) => {
    await root.createProject(name, { tables: { counters: obj({ n: num }) } });
    const p = await root.project(name);
    for (let i = 0; i < revisions; i++) await (await p.put('main', 'counters', 'visits', { n: i }), p.commit('main'));
    return p;
  };
  const [young, old] = [await counter('young', 20), await counter('old', 400)];
  const times = new Map([young, old].map((p) => [p, [] as number[]]));
  for (let i = 0; i < 15; i++)
    for (const [p, list] of times) {
      await p.put('main', 'counters', 'visits', { n: -i });
      const started = performance.now();
      await p.commit('main');
      list.push(performance.now() - started);
    }
  const [early, late] = [...times.values()].map((list) => list.sort((a, b) => a - b)[7]);
  assert.ok(
    late <= 2 * SLACK * early + 5,
    `median commit: ${early.toFixed(1)} ms after 20, ${late.toFixed(1)} ms after 400`,
  );
});
