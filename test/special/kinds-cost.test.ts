// Regression and feature tests (counted apart): the cost of kinds, the whole file.
// Kinds cost nothing at run time: a put into a table whose special fields are kinds (a link, a formula) sends as many
// statements as the same put sent before kinds, the fields then written as keywords (16, counted on that engine),
// and reads the catalog once: a table using kinds only loads no definitions.
import assert from 'node:assert/strict';
import pg from 'pg';
import { after, test } from 'node:test';
import { closeAll, engine } from '../harness/db.ts';
import { formula, link, num, obj, str } from '../dsl/schema.ts';

after(closeAll);
const BEFORE_THE_STAGE = 16;
const CATALOG_READ = `v.tbl::text = '00000000-0000-0000-0000-000000000000'`;
const sent = { on: false, texts: [] as string[] };
const send = pg.Client.prototype.query as (...a: any[]) => any;
pg.Client.prototype.query = function (this: pg.Client, ...a: any[]) {
  if (sent.on) sent.texts.push(typeof a[0] === 'string' ? a[0] : (a[0]?.text ?? ''));
  return send.apply(this, a);
} as any;

void test('kinds cost: a put into a table of links and formulas sends what it sent before; no definitions read', async () => {
  const e = await engine(undefined, { worker: false });
  const name = `kinds-cost-${process.pid}`;
  await e.createProject(name);
  const p = await e.project(name);
  await p.createTable('main', 'authors', obj({ name: str }));
  await p.createTable(
    'main',
    'books',
    obj({ author: link('authors'), price: num, qty: num, total: formula('price * qty') }),
  );
  await p.put('main', 'authors', 'leo', { name: 'Leo' });
  await p.put('main', 'books', 'warm-up', { author: 'leo', price: 1, qty: 1, total: 0 });
  sent.on = true;
  await p.put('main', 'books', 'war', { author: 'leo', price: 2, qty: 3, total: 0 });
  sent.on = false;
  assert.equal(sent.texts.filter((text) => text.includes(CATALOG_READ)).length, 1, 'the catalog read once');
  assert.equal(sent.texts.length, BEFORE_THE_STAGE);
});
