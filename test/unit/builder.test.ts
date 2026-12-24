// The schema builder (src/schema): every method against the hand-written document; the editor of a stored
// document keeps node identities, `required` places and index entries; `s.edit` edits a read. No database: the
// engine's acceptance of these documents is the chains' business.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Editor, s } from '../../src/schema/index.ts';

const str = { type: 'string' },
  num = { type: 'number' };
const obj = (properties: Record<string, object>, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const fieldsOf = (shape: Parameters<typeof s.table>[0]) => s.table(shape).schema.properties;

void test('builder: scalars, choices and structures as hand-written; no x-id, no x-order', () => {
  const email = s.object({ kind: s.literal('email'), address: s.string() });
  const built = s.table({
    name: s
      .string()
      .min(1)
      .max(20)
      .pattern(/^[A-Z]/i)
      .default('A'),
    rate: s.number().gt(0).lt(1).min(0),
    status: s.enum(['draft', 'done']),
    size: s.enum([1, 2]).nullable(),
    note: s.string().optional(),
    score: s.union([s.number(), email]).nullable(),
    tags: s.array(s.string()).min(1).max(3),
    prices: s.dictionary(s.number()),
  }).schema;
  assert.deepEqual(
    built,
    obj(
      {
        name: { type: 'string', minLength: 1, maxLength: 20, pattern: '^[A-Z]', default: 'A' },
        rate: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1, minimum: 0 },
        status: { type: 'string', enum: ['draft', 'done'] },
        size: { type: ['number', 'null'], enum: [1, 2, null] },
        note: str,
        score: { oneOf: [num, obj({ kind: { const: 'email' }, address: str }), { type: 'null' }] },
        tags: { type: 'array', items: str, minItems: 1, maxItems: 3 },
        prices: { type: 'object', additionalProperties: num },
      },
      ['name', 'rate', 'status', 'size', 'score', 'tags', 'prices'],
    ),
  );
});

void test('builder: references, computed fields, definitions and index entries as hand-written', () => {
  const money = s.def('Money', { amount: s.number(), currency: s.string().param('currency') });
  const line = s.def('Line', { qty: s.integer() });
  const eur = { currency: s.enum(['EUR']) };
  assert.deepEqual(
    fieldsOf({
      author: s.link('authors'),
      holder: s.link(['authors', 'publishers']),
      view: s.tableRef({ onRemove: 'restrict' }),
      sortBy: s.fieldRef('view'),
      total: s.number().formula('price * qty'),
      cover: s.file(),
      created: s.sys.createdAt(),
      price: money.with(eur),
      home: money.description('home'),
    }),
    {
      author: { $ref: 'builtin:Link', 'x-with': { to: 'authors' } },
      holder: { $ref: 'builtin:LinkPair', 'x-with': { to: ['authors', 'publishers'] } },
      view: { $ref: 'builtin:TableRef', 'x-with': { onRemove: 'restrict' } },
      sortBy: { $ref: 'builtin:FieldRef', 'x-with': { of: 'view' } },
      total: { $ref: 'builtin:Formula', 'x-with': { result: num, expression: 'price * qty' } },
      cover: { $ref: 'builtin:File' },
      created: { $ref: 'builtin:createdAt' },
      price: { $ref: 'project:Money', 'x-with': { currency: { type: 'string', enum: ['EUR'] } } },
      home: { $ref: 'project:Money', description: 'home' },
    },
  );
  assert.deepEqual(money.schema, {
    ...obj({ amount: num, currency: { type: 'string', 'x-param': 'currency' } }),
    'x-params': { properties: { currency: { 'x-slot': true } } },
  });
  const goods = s
    .table({ sku: s.string().index(), specs: s.object({ color: s.string().index(), weight: s.number() }) })
    .search()
    .index(['specs.weight', 'sku'])
    .defs(line);
  assert.deepEqual(goods.schema['x-indexes'], [
    { fields: [['sku']] },
    { fields: [['specs', 'color']] },
    { fields: [['specs', 'weight'], ['sku']] },
    { kind: 'search' },
  ]);
  assert.deepEqual(goods.schema.required, ['sku', 'specs'], 'defs keep the document');
  assert.deepEqual(goods.schema.$defs, { Line: obj({ qty: { type: 'integer' } }) });
});

void test('editor: move and change keep x-ids and required places; add and remove bring and drop index entries; s.edit carries the version read', () => {
  const stored = {
    ...obj({ title: { ...str, 'x-id': 't1' }, price: { ...num, 'x-id': 'p1' }, sku: { ...str, 'x-id': 's1' } }),
    'x-id': 'root',
    'x-indexes': [{ fields: [['sku']] }],
  };
  const edited = new Editor(stored)
    .move('title', 'name')
    .change('price', (f) => f.min(0))
    .remove('sku')
    .add('isbn', s.string().index());
  assert.deepEqual(edited.schema, {
    ...obj({ name: { ...str, 'x-id': 't1' }, price: { ...num, minimum: 0, 'x-id': 'p1' }, isbn: str }, [
      'name',
      'price',
      'isbn',
    ]),
    'x-id': 'root',
    'x-indexes': [{ fields: [['isbn']] }],
  });
  const cast = new Editor(stored).change('title', () => s.integer()).schema; // a fresh node keeps the stored x-id
  assert.deepEqual(cast.properties.title, { type: 'integer', 'x-id': 't1' });
  assert.deepEqual(cast.required, ['title', 'price', 'sku'], 'a changed field keeps its place');
  const saved = s.edit({ name: 'books', schema: stored, version: 'v1' }, (t) => t.move('title', 'name'));
  assert.deepEqual([saved.name, saved.expect, (saved.schema as any).properties.name['x-id']], ['books', 'v1', 't1']);
});

// Regression and feature tests (counted apart): the editor of a definition read.
void test('editor: a move to another parent keeps the node and its required place; s.edit of a definition read', () => {
  const pages = { ...num, 'x-id': 'p1' };
  const title = { ...str, 'x-id': 't1' };
  const stored = { ...obj({ title, meta: { ...obj({ pages }), 'x-id': 'm1' } }), 'x-id': 'root' };
  const moved = new Editor(stored).move('title', 'meta.heading').move('meta.pages', 'pages').schema;
  assert.deepEqual(moved, { ...obj({ meta: { ...obj({ heading: title }), 'x-id': 'm1' }, pages }), 'x-id': 'root' });
  const read = { name: 'Address', schema: obj({ street: str }), version: 'v7' };
  const address = s.edit(read, (d) => d.add('city', s.string()));
  assert.deepEqual(address, { name: 'Address', schema: obj({ street: str, city: str }), expect: 'v7' });
});

// Regression and feature tests (counted apart): coverage gaps, to the end of the file.
void test('builder: a local ref by definition or by name; an edit of a missing field throws, naming it', () => {
  const address = s.def('Address', { city: s.string() });
  assert.deepEqual(fieldsOf({ home: s.local(address), tree: s.local('Node') }), {
    home: { $ref: '#/$defs/Address' },
    tree: { $ref: '#/$defs/Node' },
  });
  const stored = obj({ title: { ...str, 'x-id': 'title-id' }, meta: obj({ note: str }) });
  for (const edit of [
    (e: Editor) => e.move('subtitle', 'caption'),
    (e: Editor) => e.change('subtitle', () => s.string()),
    (e: Editor) => e.add('missing.note', s.string()),
  ])
    assert.throws(() => edit(new Editor(stored)), /schema edit: no such field (subtitle|missing\.note)/);
});

// Options of references and a formula's result written as the kinds' arguments.
void test('builder: kinds take their options as arguments; a formula keeps the node it is made from', () => {
  assert.deepEqual(fieldsOf({ by: s.link('authors', { nullable: true, onRemove: 'clear', default: null }) }).by, {
    $ref: 'builtin:Link',
    'x-with': { to: 'authors', nullable: true, onRemove: 'clear', default: null },
  });
  assert.deepEqual(fieldsOf({ total: s.number().nullable().default(0).title('Total').formula('a * b').optional() }), {
    total: {
      $ref: 'builtin:Formula',
      'x-with': { result: { type: ['number', 'null'], default: 0 }, expression: 'a * b' },
      title: 'Total',
    },
  });
  assert.deepEqual(fieldsOf({ table: s.tableRef(), sort: s.fieldRef('table', { nullable: true }) }), {
    table: { $ref: 'builtin:TableRef' },
    sort: { $ref: 'builtin:FieldRef', 'x-with': { of: 'table', nullable: true } },
  });
});
