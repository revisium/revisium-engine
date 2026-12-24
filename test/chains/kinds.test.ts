// Regression and feature tests (counted apart): the written form of refs and kinds, the whole file.
// The written form of refs. A `$ref` replaces its node: beside it only `x-with`, `title`, `description` and the engine's
// ids, for local, project and built-in refs alike, in tables and definitions, through every save. A definition declares
// in `x-params` the schema slots it marks with `x-param`: an undeclared or unused slot, a value parameter, an argument for
// no declared slot are refused; a slot not listed in `required` may be left out (the definition's own node applies).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { engine } from '../harness/db.ts';
import { chain } from '../dsl/run.ts';
import {
  backlinks,
  bundle,
  commit,
  def,
  defs,
  fork,
  head,
  log,
  migrate,
  on,
  order,
  patchDef,
  patchSchema,
  put,
  putMany,
  refused,
  remove,
  rename,
  renameTable,
  result,
  rows,
  schema,
  see,
  draft,
  setDef,
  setSchema,
  table,
  merge,
} from '../dsl/actions.ts';
import {
  arr,
  fieldRef,
  formula,
  int,
  link,
  linkPair,
  local,
  num,
  obj,
  str,
  tableRef,
  use,
  withSlots,
} from '../dsl/schema.ts';

const currencySlot = { type: 'string', 'x-param': 'currency' };
const money = withSlots(obj({ amount: num, currency: currencySlot }), 'currency');
const euros = { currency: { type: 'string', enum: ['EUR'] } };
const price = (amount: number, currency: string) => ({ amount, currency });
const cover = { $ref: 'builtin:File' };

chain('declared slots: a use binds a declared slot or leaves it out; undeclared, unused and value parameters refused', [
  def('Money', money),
  table('products', obj({ title: str, price: use('Money', euros), listPrice: use('Money') })),
  put('products', 'pen', { title: 'Pen', price: price(3, 'EUR'), listPrice: price(4, 'USD') }),
  see(draft(), 'products', 'pen', { title: 'Pen', price: price(3, 'EUR'), listPrice: price(4, 'USD') }),
  refused(
    'invalid_data',
    undefined,
    put('products', 'pencil', { title: 'Pencil', price: price(1, 'USD'), listPrice: price(1, 'USD') }),
  ),
  refused(
    'invalid_data',
    [{ table: 'project:Undeclared', path: ['currency'] }],
    def('Undeclared', obj({ amount: num, currency: currencySlot })),
  ),
  refused(
    'invalid_data',
    [{ table: 'project:Unused', path: [] }],
    def('Unused', withSlots(obj({ amount: num }), 'currency')),
  ),
  refused(
    'unsupported',
    [{ table: 'project:Rate', path: [] }],
    def('Rate', { ...obj({ value: currencySlot }), 'x-params': { properties: { currency: { type: 'string' } } } }),
  ),
  refused('invalid_data', undefined, table('orders', obj({ total: use('Money', { amount: num }) }))),
  // a slot of a local entry inside a definition is that entry's: the definition takes no argument for it
  def('Shelf', {
    ...obj({ book: local('Book') }),
    $defs: { Book: withSlots(obj({ title: { ...str, 'x-param': 'title' } })) },
  }),
  refused('invalid_data', undefined, table('libraries', obj({ shelf: use('Shelf', { title: { type: 'integer' } }) }))),
  // a `$defs` node has no data path: the subject names the table, the message the node's pointer
  refused(
    'invalid_data',
    [{ table: 'orders' }],
    table('orders', {
      ...obj({ lines: arr(local('Line')) }),
      $defs: { Line: obj({ qty: { ...num, 'x-param': 'qty' } }) },
    }),
  ),
  refused(
    'invalid_data',
    [{ table: 'project:Money', path: ['currency'] }],
    setDef('Money', obj({ amount: num, currency: currencySlot })),
  ),
  def('Fee', { ...money, 'x-params': { ...money['x-params'], required: ['currency'] } }),
  refused('invalid_data', undefined, table('fees', obj({ fee: use('Fee') }))),
  table('fees', obj({ fee: use('Fee', euros) })),
  put('fees', 'delivery', { fee: price(5, 'EUR') }),
]);

chain('a $ref replaces its node: a sibling other than x-with, title, description is refused through every save', [
  def('Money', money),
  table('products', obj({ title: str, price: { ...use('Money', euros), title: 'Price', description: 'In euros' } })),
  put('products', 'pen', { title: 'Pen', price: price(3, 'EUR') }),
  refused(
    'invalid_data',
    [{ table: 'books', path: ['cover'] }],
    table('books', obj({ cover: { ...cover, description: 'x', type: 'object' } })),
  ),
  refused(
    'invalid_data',
    [{ table: 'books', path: ['price'] }],
    table('books', obj({ price: { ...use('Money', euros), default: price(0, 'EUR') } })),
  ),
  refused(
    'invalid_data',
    [{ table: 'books', path: ['lines', '*'] }],
    table('books', { ...obj({ lines: arr({ ...local('Line'), minItems: 1 }) }), $defs: { Line: obj({ qty: num }) } }),
  ),
  refused(
    'invalid_data',
    [{ table: 'project:Shipment', path: ['cost'] }],
    def('Shipment', obj({ cost: { ...use('Money', euros), 'x-link': 'products' } })),
  ),
  refused(
    'invalid_data',
    [{ table: 'products', path: ['price'] }],
    setSchema('products', obj({ title: str, price: { ...use('Money', euros), readOnly: true } })),
  ),
  refused(
    'invalid_data',
    [{ table: 'products', path: ['cover'] }],
    migrate([{ op: 'add', table: 'products', path: ['cover'], schema: { ...cover, default: null } }]),
  ),
  see(draft(), 'products', 'pen', { title: 'Pen', price: price(3, 'EUR') }),
]);

// Kinds. Links, pairs, table and field references and formulas are uses of built-ins the plugins ship in code:
// written as `$ref` + `x-with`, read back as written, standing for the node their arguments make (defaults applied).
const writers = obj({ name: str });
const books = {
  title: str,
  author: link('authors'),
  editor: link('editors', { nullable: true }),
  holder: linkPair(['authors', 'editors']),
  shelf: tableRef(),
  sortBy: fieldRef('shelf'),
  price: num,
  qty: num,
  total: formula('price * qty'),
};
const war = { title: 'War', author: 'tolstoy', editor: null, holder: { table: 'editors', row: 'max' }, shelf: 'books' };
const warRow = { ...war, sortBy: 'title', price: 2, qty: 3, total: 0 };

chain('kinds 1: each kind written, read back as written, its rows validated by its node; parameter defaults apply', [
  table('authors', writers),
  table('editors', writers),
  put('authors', 'tolstoy', { name: 'Leo' }),
  put('editors', 'max', { name: 'Max' }),
  table('books', obj(books)),
  schema(draft(), 'books', obj(books)),
  put('books', 'war', warRow),
  see(draft(), 'books', 'war', { ...warRow, total: 6 }),
  refused('dangling_ref', [{ table: 'authors', id: 'max' }], put('books', 'peace', { ...warRow, author: 'max' })),
  refused('invalid_data', undefined, put('books', 'peace', { ...warRow, author: null })), // nullable: false by default
  bundle(draft(), 'books', [{ ...warRow, author: null }, warRow, { ...warRow, editor: 'max' }], [false, true, true]),
  refused('in_use', [{ table: 'books', id: 'war' }], remove('authors', 'tolstoy')), // onRemove: restrict by default
]);

chain('kinds 2: a plugin keyword, an unknown, missing or ill-typed argument, an object result are refused', [
  table('authors', writers),
  refused(
    'invalid_data',
    [{ table: 'raw', path: ['author'] }],
    table('raw', obj({ author: { type: 'string', 'x-link': 'authors' } })),
  ),
  refused(
    'invalid_data',
    [{ table: 'raw', path: ['author'] }],
    table('raw', obj({ author: link('authors', { colour: 1 }) })),
  ),
  refused(
    'invalid_data',
    [{ table: 'raw', path: ['author'] }],
    table('raw', obj({ author: { $ref: 'builtin:Link' } })),
  ),
  refused('invalid_data', undefined, table('raw', obj({ author: link('authors', { nullable: 'yes' }) }))),
  refused('invalid_data', undefined, table('raw', obj({ list: link(['authors'] as any) }))), // a list is a pair's
  refused(
    'invalid_data',
    [{ table: 'raw', path: ['sum'] }],
    table('raw', obj({ sum: formula('1', { type: 'object' }) })),
  ),
  refused('dangling_ref', undefined, table('raw', obj({ author: link('ghosts') }))),
  refused('invalid_data', undefined, def('Raw', obj({ total: { type: 'number', 'x-formula': { expression: '1' } } }))),
]);

// A field made a kind keeps its x-id, its place and its address (a field reference to it reads the same): a link encodes
// the names it holds, a formula recomputes (a loss of edited values unless allowed); made plain again, a link decodes and
// a formula keeps its last values. Through ops on the node (ids kept) and through whole documents without ids.
const plainBook = { title: str, author: str, price: num, qty: num, total: num };
const linkedBook = { ...plainBook, author: link('authors'), total: formula('price * qty') };
const asKinds = [
  { op: 'replace', path: '/properties/author', value: link('authors') },
  { op: 'replace', path: '/properties/total', value: formula('price * qty') },
];
const derived = (field: string, on: boolean, was?: object) => ({
  op: 'derived',
  id: '+',
  path: [field],
  on,
  ...(was && { was }),
});
// The same through ops on the nodes' own members: the nodes keep their ids.
const idsKept = ['author', 'total'].flatMap((field, i) => [
  { op: 'remove', path: `/properties/${field}/type` },
  ...Object.entries(asKinds[i].value).map(([k, value]) => ({ op: 'add', path: `/properties/${field}/${k}`, value })),
]);
const encoded = (field: string) => ({ op: 'encode', id: '+', path: [field], target: '+' });
const columns = (...names: string[]) => names.map((column) => ({ id: column, data: { source: 'books', column } }));
chain('kinds 3: identity: a field becoming a kind and plain again keeps its id, place and address', [
  table('authors', writers),
  put('authors', 'tolstoy', { name: 'Leo' }),
  table('books', obj(plainBook)),
  table('views', obj({ source: tableRef(), column: fieldRef('source') })),
  putMany('views', columns('author', 'total')),
  put('books', 'war', { title: 'War', author: 'tolstoy', price: 2, qty: 3, total: 1 }),
  refused('data_loss', [{ table: 'books', id: 'war' }], setSchema('books', obj(linkedBook))),
  setSchema('books', obj(linkedBook), { allowLoss: true }),
  log(draft(), 'books', [{ g: 1, ops: [encoded('author'), derived('total', true)], loss: 1 }]),
  setSchema('books', obj(linkedBook)), // the same document again: nothing changes
  rename('authors', 'tolstoy', 'leo'),
  see(draft(), 'books', 'war', { title: 'War', author: 'leo', price: 2, qty: 3, total: 6 }),
  rows(draft(), 'views', {
    author: { source: 'books', column: 'author' },
    total: { source: 'books', column: 'total' },
  }),
  order(draft(), 'books', ['title', 'author', 'price', 'qty', 'total']),
  commit(),
  patchSchema('books', [
    { op: 'replace', path: '/properties/author', value: str },
    { op: 'replace', path: '/properties/total', value: num },
  ]),
  see(draft(), 'books', 'war', { title: 'War', author: 'leo', price: 2, qty: 3, total: 6 }),
  put('books', 'war', { title: 'War', author: 'anyone', price: 2, qty: 3, total: 1 }),
  rows(draft(), 'views', {
    author: { source: 'books', column: 'author' },
    total: { source: 'books', column: 'total' },
  }),
  commit(),
  refused('dangling_ref', [{ table: 'authors', id: 'anyone' }], patchSchema('books', asKinds)),
  put('books', 'war', { title: 'War', author: 'leo', price: 2, qty: 3, total: 1 }),
  patchSchema('books', idsKept, { allowLoss: true }),
  see(draft(), 'books', 'war', { title: 'War', author: 'leo', price: 2, qty: 3, total: 6 }),
  rows(draft(), 'views', {
    author: { source: 'books', column: 'author' },
    total: { source: 'books', column: 'total' },
  }),
  def('Book', obj(plainBook)),
  table('shelves', obj({ book: use('Book') })),
  put('shelves', 'top', { book: { title: 'War', author: 'leo', price: 1, qty: 1, total: 0 } }),
  setDef('Book', obj(linkedBook), { allowLoss: true }),
  rename('authors', 'leo', 'lev'),
  see(draft(), 'shelves', 'top', { book: { title: 'War', author: 'lev', price: 1, qty: 1, total: 1 } }),
]);

// Arguments changed: a link retargeted keeps its stored identities (a same-named row of the new table does not take
// over), a link made non-nullable refuses its nulls, a formula's result type casts, its text recomputes. An explicit cast
// edits a formula's result type; a link has none. Ops, previews and logs carry the uses as written, never a keyword.
const loans = {
  title: str,
  author: link('authors', { nullable: true }),
  qty: int,
  total: formula('qty * 2', { type: 'integer' }),
};
const titled = { ...loans, total: formula('title', { type: 'string' }) };
const editor = link('authors', { nullable: true, default: null });
const added = { ...titled, editor, half: formula('qty / 2') };
const addHalf = { op: 'add', path: ['half'], schema: added.half, default: 0 };
const addEditor = { op: 'add', path: ['editor'], schema: editor, default: null };
chain('kinds 4: arguments changed: a retarget, nullability, a result type, a text; ops and logs show uses', [
  table('authors', writers),
  table('writers', writers),
  putMany('authors', [{ id: 'tolstoy', data: { name: 'Leo' } }]),
  putMany('writers', [{ id: 'tolstoy', data: { name: 'Another' } }]),
  table('books', obj(loans)),
  putMany('books', [
    { id: 'war', data: { title: 'War', author: 'tolstoy', qty: 3, total: 0 } },
    { id: 'anon', data: { title: 'Anon', author: null, qty: 1, total: 0 } },
  ]),
  commit(),
  refused(
    'dangling_ref',
    undefined,
    setSchema('books', obj({ ...loans, author: link('writers', { nullable: true }) })),
  ),
  refused(
    'invalid_data',
    [{ table: 'books', id: 'anon' }],
    setSchema('books', obj({ ...loans, author: link('authors') })),
  ),
  refused('unsupported', undefined, migrate([{ op: 'cast', table: 'books', path: ['author'], to: 'number' }])),
  migrate([{ op: 'cast', table: 'books', path: ['total'], to: 'number' }]),
  schema(draft(), 'books', obj({ ...loans, total: formula('qty * 2') })),
  commit(),
  setSchema('books', obj(titled)),
  see(draft(), 'books', 'war', { title: 'War', author: 'tolstoy', qty: 3, total: 'War' }),
  commit(),
  setSchema('books', obj(added), { dry: true }),
  result({
    ops: [addHalf, addEditor].map((o) => ({ table: 'books', ...o })),
    changed: [2, 2],
    failing: [],
    loss: [0, 0],
  }),
  setSchema('books', obj({ ...added, total: str })),
  log(draft(), 'books', [
    { g: 1, ops: [{ op: 'cast', id: '+', path: ['total'], to: 'number' }] },
    { g: 2, ops: [{ op: 'cast', id: '+', path: ['total'], to: 'string' }] },
    {
      g: 3,
      ops: [addHalf, addEditor, encoded('editor'), derived('total', false, titled.total)].map((o) => ({
        ...o,
        id: '+',
      })),
    },
  ]),
]);

// Renames rewrite arguments where they are written: a table renamed in every link's `to` (tables, definitions used or
// not, local definitions), a top-level field moved in the `of` of field references, a table renamed in the formulas that read it.
const ghost = { table: 'authors', row: 'ghost' };
const withLocal = (table: string) => ({ ...obj({ by: local('Who') }), $defs: { Who: obj({ who: link(table) }) } });
const ordersOf = (table: string) => obj({ customer: link(table), amount: num });
chain('kinds 5: renames rewrite link targets in every document, `of` and expressions; no keyword is written', [
  table('customers', obj({ name: str })),
  table('orders', ordersOf('customers')),
  setSchema('customers', obj({ name: str, debt: formula('sum(@referrers(orders.customer)[*].amount)') })),
  def('Used', obj({ who: link('customers') })),
  def('Unused', obj({ who: link('customers') })),
  table('notes', obj({ about: use('Used') })),
  table('locals', withLocal('customers')),
  table('views', obj({ source: tableRef(), column: fieldRef('source') })),
  renameTable('customers', 'clients'),
  renameTable('orders', 'purchases'),
  patchSchema('views', [{ op: 'move', from: '/properties/source', path: '/properties/origin' }]),
  schema(draft(), 'purchases', ordersOf('clients')),
  schema(draft(), 'clients', obj({ name: str, debt: formula('sum(@referrers(purchases.customer)[*].amount)') })),
  defs(draft(), { Used: obj({ who: link('clients') }), Unused: obj({ who: link('clients') }) }),
  schema(draft(), 'locals', withLocal('clients')),
  schema(draft(), 'views', obj({ origin: tableRef(), column: fieldRef('origin') })),
]);

// A pair is a pair whatever the number of its tables; its members have ids of their own (a field reference tells them
// apart); its backlinks and an item's removal reach it.
const card = (owner: string, ...holders: string[]) => ({
  owner: { table: 'people', row: owner },
  holders: holders.map((row) => ({ table: 'people', row })),
});
chain('kinds 6: a pair of one table stores { table, row }; field references to its members; backlinks, remove-item', [
  table('people', writers),
  putMany('people', [
    { id: 'ann', data: { name: 'Ann' } },
    { id: 'bob', data: { name: 'Bob' } },
  ]),
  table('cards', obj({ owner: linkPair(['people']), holders: arr(linkPair(['people'], { onRemove: 'remove-item' })) })),
  put('cards', 'first', card('bob', 'ann', 'bob')),
  refused('invalid_data', undefined, put('cards', 'second', { owner: { table: 'people' }, holders: [] })),
  refused('invalid_data', undefined, put('cards', 'second', { owner: { row: 'ann' }, holders: [] })),
  backlinks(draft(), 'people', 'ann', [{ table: 'cards', id: 'first', path: ['holders', '*', 'row'] }]),
  table('views', obj({ source: tableRef(), column: fieldRef('source') })),
  putMany(
    'views',
    columns('owner.table', 'owner.row').map((v) => ({ ...v, data: { ...v.data, source: 'cards' } })),
  ),
  rows(draft(), 'views', {
    'owner.table': { source: 'cards', column: 'owner.table' },
    'owner.row': { source: 'cards', column: 'owner.row' },
  }),
  remove('people', 'ann'),
  see(draft(), 'cards', 'first', card('bob', 'bob')),
]);

// No plugin handles a kind in a union arm, a dictionary value or a recursion (also through a definition used there).
const recursive = (member: object) => ({
  ...obj({ root: local('Node') }),
  $defs: { Node: obj({ member, kids: arr(local('Node')) }) },
});
chain('kinds 7: a kind in a union arm, a dictionary value or a recursion is refused', [
  table('authors', writers),
  def('Signed', obj({ by: link('authors') })),
  refused('unsupported', undefined, table('refused', obj({ x: { oneOf: [link('authors'), num] } }))),
  refused('unsupported', undefined, table('refused', obj({ x: { type: 'object', additionalProperties: tableRef() } }))),
  refused('unsupported', undefined, table('refused', recursive(link('authors')))),
  refused('unsupported', undefined, table('refused', recursive(use('Signed')))),
]);

// Defaults of an added required field (a pair's and a field reference's: checked only, never added on data); `null` only where nullable; `clear` needs nullable, `remove-item` an array item
// at or above it (the nearest goes); a link without default and a slot left out are accepted.
chain('kinds 10: parameter defaults fill an added field; null and removal policies by place', [
  table('authors', writers),
  putMany('authors', [
    { id: 'leo', data: { name: 'Leo' } },
    { id: 'gogol', data: { name: 'Nikolai' } },
  ]),
  table('books', obj({ title: str })),
  put('books', 'war', { title: 'War' }),
  setSchema(
    'books',
    obj({
      title: str,
      author: link('authors', { default: 'leo' }),
      shelf: tableRef({ default: 'authors' }),
    }),
  ),
  see(draft(), 'books', 'war', { title: 'War', author: 'leo', shelf: 'authors' }),
  table('owned', obj({ owner: linkPair(['authors'], { default: { table: 'authors', row: 'leo' } }) })), // no data: checked
  refused('dangling_ref', undefined, table('refused', obj({ owner: linkPair(['authors'], { default: ghost }) }))),
  table('views', obj({ source: tableRef(), column: fieldRef('source', { default: 'name' }) })), // no data: checked
  refused('invalid_data', undefined, table('refused', obj({ by: link('authors', { default: null }) }))),
  refused('unsupported', undefined, table('refused', obj({ by: link('authors', { onRemove: 'clear' }) }))),
  refused(
    'unsupported',
    undefined,
    table('refused', obj({ details: obj({ by: link('authors', { onRemove: 'remove-item' }) }) })),
  ),
  table(
    'tagged',
    obj({
      tags: arr(link('authors', { onRemove: 'remove-item' })),
      lines: arr(obj({ details: obj({ by: link('authors', { onRemove: 'remove-item' }) }) })),
    }),
  ),
  put('tagged', 'mixed', { tags: ['leo', 'gogol'], lines: [{ details: { by: 'gogol' } }, { details: { by: 'leo' } }] }),
  remove('authors', 'gogol'),
  see(draft(), 'tagged', 'mixed', { tags: ['leo'], lines: [{ details: { by: 'leo' } }] }),
  def('Money', money),
  table('plain', obj({ by: link('authors'), price: use('Money') })),
]);

// A merge places a changed definition's step on a table only the target has, which also uses a kind.
chain('kinds 11: merge replays a definition step on a target-only table that uses it and a kind', [
  table('authors', writers),
  put('authors', 'leo', { name: 'Leo' }),
  def('Address', obj({ street: str })),
  commit(),
  fork('feature', head()),
  patchDef('Address', [
    { op: 'move', from: '/properties/street', path: '/properties/road' },
    { op: 'replace', path: '/required', value: ['road'] },
  ]),
  commit(),
  on(
    'feature',
    table('homes', obj({ owner: link('authors'), address: use('Address') })),
    put('homes', 'first', { owner: 'leo', address: { street: 'Main' } }),
    merge(head()),
  ),
  see(draft('feature'), 'homes', 'first', { owner: 'leo', address: { road: 'Main' } }),
]);

// The kinds are listed with the definitions, read-only, by their parameters; a kind is never saved.
void test('kinds 8: definitions() lists the kinds with their parameters; setDefinition of a kind is refused', async () => {
  const e = await engine();
  const name = `kinds-listed-${process.pid}`;
  await e.createProject(name);
  const p = await e.project(name);
  const kinds = (await p.definitions({ branch: 'main', at: 'draft' })).filter(
    (d) => (d.schema as any)['x-definition']?.kind,
  );
  assert.deepEqual(kinds.map((k) => k.name).sort(), KINDS);
  for (const k of kinds) assert.ok((k.schema as any)['x-params'].properties, `${k.name}: parameters`);
  const link = await p.definition({ branch: 'main', at: 'draft' }, 'builtin:Link');
  assert.deepEqual((link.schema as any)['x-params'].required, ['to']);
  await assert.rejects(p.setDefinition('main', 'builtin:Link', obj({ to: str })), { code: 'unsupported' });
});
const KINDS = ['builtin:FieldRef', 'builtin:Formula', 'builtin:Link', 'builtin:LinkPair', 'builtin:TableRef'];

// A dry save that makes a field edited in the Draft a formula counts that loss in one more `loss` entry after the
// ops; a link made plain again is logged as `decode`. Not modelled: the model takes a link made plain for a removal.
chain(
  'kinds: a dry save counts the formula marker loss apart; a link made plain is logged decode',
  [
    table('authors', writers),
    put('authors', 'tolstoy', { name: 'Leo' }),
    table('books', obj({ author: link('authors'), qty: num, total: num })),
    put('books', 'war', { author: 'tolstoy', qty: 3, total: 1 }),
    setSchema('books', obj({ author: link('authors'), qty: num, total: formula('qty * 2') }), { dry: true }),
    result({ ops: [], changed: [], failing: [], loss: [1] }),
    commit(),
    setSchema('books', obj({ author: str, qty: num, total: num })),
    log(draft(), 'books', [{ g: 1, ops: [{ op: 'decode', id: '+', path: ['author'] }] }]),
  ],
  { model: false },
);
