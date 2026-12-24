// Regression and feature tests (counted apart): bundle parity, to the end of the file.
// Bundle parity: the engine decides on a row as a plain JSON Schema 2020-12 validator (Ajv 2020) decides on the table's
// bundle (`schema(…, { bundle: true })`). Writes are compared on documents without system fields (rows are validated as
// stored, system fields left out); every row read back (`get`, system fields shown) must pass the bundle too.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { EngineError } from '@revisium/engine';
import { DB, closeAll, engine } from '../harness/db.ts';
import { blankFile } from '../dsl/actions.ts';
import { arr, formula, int, link, linkPair, local, num, obj, str, use, withSlots } from '../dsl/schema.ts';

const asInteger = { 'x-with': { label: int } };
const labelSlot = { ...str, 'x-param': 'label' };
const categoryTree = (children: object) => ({
  ...obj({ root: { ...local('Category'), ...asInteger } }),
  $defs: { Category: withSlots(obj({ label: labelSlot, children: arr(children) }), 'label') },
});
const plainTree = {
  ...obj({ root: local('Category') }),
  $defs: { Category: obj({ label: str, children: arr(local('Category')) }) },
};
const twoLevels = (label: unknown, childLabel: unknown) => ({
  root: { label, children: [{ label: childLabel, children: [] }] },
});
const withKinds = { author: 'leo', editor: null, holder: { table: 'writers', row: 'leo' }, total: 2 };
const pendingFile = { fileId: 'cover-1', status: 'pending', url: '', ...blankFile };

// Per document: rows written (the engine and the bundle must agree on each), as `[data, accepted]`.
const documents: { table: string; doc: object; writes: [unknown, boolean][] }[] = [
  {
    table: 'categories_bound_at_every_use',
    doc: categoryTree({ ...local('Category'), ...asInteger }),
    writes: [
      [twoLevels(1, 2), true],
      [twoLevels(1, 'books'), false],
      [twoLevels('books', 2), false],
    ],
  },
  {
    table: 'categories_bound_at_the_root_only',
    doc: categoryTree(local('Category')),
    writes: [
      [twoLevels(1, 'books'), true],
      [twoLevels(1, 2), false],
    ],
  },
  {
    table: 'categories_children_bound_otherwise',
    doc: categoryTree({ ...local('Category'), 'x-with': { label: num } }),
    writes: [
      [{ root: { label: 1, children: [{ label: 2.5, children: [{ label: 3.5, children: [] }] }] } }, true],
      [{ root: { label: 1, children: [{ label: 2.5, children: [{ label: 'books', children: [] }] }] } }, false],
    ],
  },
  {
    table: 'categories_without_params',
    doc: plainTree,
    writes: [
      [twoLevels('books', 'novels'), true],
      [twoLevels('books', 7), false],
    ],
  },
  {
    table: 'prices',
    doc: obj({ price: use('Money', { currency: { type: 'string', enum: ['EUR'] } }) }),
    writes: [
      [{ price: { amount: 3, currency: 'EUR' } }, true],
      [{ price: { amount: 3, currency: 'USD' } }, false],
    ],
  },
  {
    table: 'books_with_covers',
    doc: obj({ title: str, cover: { $ref: 'builtin:File' } }),
    writes: [
      [{ title: 'War and Peace', cover: pendingFile }, true],
      [{ title: 'War and Peace', cover: 'cover.png' }, false],
    ],
  },
  {
    table: 'books_with_kinds', // kinds: each use stands for its node, also in the bundle
    doc: obj({
      author: link('writers'),
      editor: link('writers', { nullable: true }),
      holder: linkPair(['writers']),
      total: formula('2', { type: ['number', 'null'] }),
    }),
    writes: [
      [{ ...withKinds, editor: 'leo' }, true],
      [{ ...withKinds, author: null }, false],
      [{ ...withKinds, holder: 'leo' }, false],
      [{ ...withKinds, holder: { table: 'writers', row: 'leo', extra: 1 } }, false],
    ],
  },
];
const money = withSlots(obj({ amount: num, currency: { type: 'string', 'x-param': 'currency' } }), 'currency');
const withSystemFields = obj({ id: { $ref: 'builtin:id' }, createdAt: { $ref: 'builtin:createdAt' }, title: str });

const refusal = async (call: Promise<unknown>) =>
  call.then(
    () => 'accepted',
    (e: EngineError) => e.code,
  );

void test('bundle parity: a write is accepted exactly when Ajv 2020 accepts it on the bundle; rows read back pass it', async () => {
  const e = await engine(DB);
  const name = `parity${process.pid}`;
  await e.createProject(name);
  const p = await e.project(name);
  const draft = { branch: 'main', at: 'draft' as const };
  await p.createDefinition('main', 'Money', money);
  await p.createTable('main', 'writers', obj({ name: str }));
  await p.put('main', 'writers', 'leo', { name: 'Leo' });
  for (const { table, doc, writes } of documents) {
    await p.createTable('main', table, doc);
    const bundleAccepts = new Ajv2020({ strict: false }).compile(
      (await p.schema(draft, table, { bundle: true })).schema,
    );
    for (const [i, [data, accepted]] of writes.entries()) {
      const engineVerdict = await refusal(p.put('main', table, `row-${i}`, data));
      assert.equal(engineVerdict, accepted ? 'accepted' : 'invalid_data', `${table} engine on ${JSON.stringify(data)}`);
      assert.equal(bundleAccepts(data), accepted, `${table} bundle on ${JSON.stringify(data)}`);
    }
  }
  await p.createTable('main', 'books', withSystemFields);
  await p.put('main', 'books', 'war-and-peace', { title: 'War and Peace' });
  for (const table of [...documents.map((d) => d.table), 'books']) {
    const bundled = (await p.schema(draft, table, { bundle: true })).schema;
    assert.doesNotMatch(
      JSON.stringify(bundled),
      /x-with/,
      `${table}: a use points at its binding's entry, no arguments`,
    );
    const bundleAccepts = new Ajv2020({ strict: false }).compile(bundled);
    for (const row of (await p.list(draft, table, { limit: 100 })).items) {
      const read = (await p.get(draft, table, row.id))!.data;
      assert.ok(bundleAccepts(read), `${table}/${row.id} read back fails the bundle: ${JSON.stringify(read)}`);
    }
  }
});

void test('a local $defs name with a catalog prefix is refused at save: the bundle would shadow it', async () => {
  const e = await engine(DB);
  const name = `shadow${process.pid}`;
  await e.createProject(name);
  const p = await e.project(name);
  for (const prefix of ['builtin:', 'project:']) {
    const shadowing = {
      ...obj({ cover: local(`${prefix}File`), real: { $ref: 'builtin:File' } }),
      $defs: { [`${prefix}File`]: int },
    };
    const refused = await p.createTable('main', 'books', shadowing).catch((err: EngineError) => err);
    assert.ok(
      refused instanceof EngineError && refused.code === 'invalid_data',
      `${prefix}: ${JSON.stringify(refused)}`,
    );
    assert.match(refused.message, new RegExp(`/\\$defs/${prefix}File`));
  }
  await closeAll();
});
