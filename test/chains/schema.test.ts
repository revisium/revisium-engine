// Schemas: migrations by path, casts, document saves (ids by path), and what the model holds (fields added and removed
// at the top level, definitions by name).
import { chain } from '../dsl/run.ts';
import {
  commit,
  def,
  defs,
  deleteDef,
  deleteTable,
  diff,
  draft,
  draftVersion,
  finishedJobs,
  head,
  log,
  as,
  migrate,
  order,
  patchDef,
  patchSchema,
  put,
  putMany,
  refused,
  result,
  revert,
  renameTable,
  rows,
  schema,
  see,
  setDef,
  setSchema,
  table,
  tables,
} from '../dsl/actions.ts';
import { arr, int, link, num, obj, readBack, str, use } from '../dsl/schema.ts';

chain('fields: add and remove at the top; pending values need consent; one migration per Draft', [
  table('books', obj({ title: str, pages: num })),
  put('books', 'dune', { title: 'Dune', pages: 1 }),
  commit(),
  migrate([{ op: 'add', table: 'books', path: ['genre'], schema: str, default: 'unknown' }]),
  refused('migration_pending', undefined, migrate([{ op: 'remove', table: 'books', path: ['title'] }])),
  commit(),
  put('books', 'emma', { title: 'Emma', pages: 2, genre: 'novel' }),
  refused('data_loss', [{ table: 'books', id: 'emma' }], migrate([{ op: 'remove', table: 'books', path: ['title'] }])),
  migrate([{ op: 'remove', table: 'books', path: ['title'] }], { allowLoss: true }),
  rows(draft(), 'books', { dune: { pages: 1, genre: 'unknown' }, emma: { pages: 2, genre: 'novel' } }),
  schema(draft(), 'books', obj({ pages: num, genre: str })),
  diff(head(), draft(), ['added books/emma', 'changed books', 'changed books/dune']),
]);

chain('definitions by name: a table validates through one; a used one is not deleted', [
  def('Money', obj({ amount: num })),
  table('products', obj({ price: use('Money') })),
  put('products', 'pen', { price: { amount: 1 } }),
  refused('invalid_data', undefined, put('products', 'ink', { price: { amount: 'ten' } })),
  refused('in_use', [{ table: 'products' }], deleteDef('Money')),
  commit(),
  defs(head(), { Money: obj({ amount: num }) }),
  deleteTable('products'),
  deleteDef('Money'),
  defs(draft(), {}),
]);

const variant = (price: string, sku: string, label: string) => ({ price, sku, label });
const OPS = [
  { op: 'cast', table: 'products', path: ['variants', '*', 'price'], to: 'number' },
  { op: 'add', table: 'products', path: ['variants', '*', 'stock'], schema: num, default: 0 },
  { op: 'move', table: 'products', path: ['variants', '*', 'label'], to: ['variants', '*', 'meta', 'label'] },
  { op: 'remove', table: 'products', path: ['variants', '*', 'sku'] },
  { op: 'add', table: 'products', path: ['box', 'height'], schema: num, default: 5 },
];
chain('migrations by path: objects and every array item; a failing cast names its row, nothing changes', [
  table(
    'products',
    obj({ title: str, box: obj({ width: num }), variants: arr(obj({ price: str, sku: str, label: str })) }),
  ),
  put('products', 'boot', {
    title: 'Boot',
    box: { width: 1 },
    variants: [variant('10', 'boot-small', 'small'), variant('2.5', 'boot-big', 'big')],
  }),
  put('products', 'cap', { title: 'Cap', box: { width: 2 }, variants: [] }),
  put('products', 'hat', { title: 'Hat', box: { width: 3 }, variants: [variant('n/a', 'hat-one', 'one')] }),
  commit(),
  refused('cast_failed', [{ table: 'products', id: 'hat' }], migrate(OPS)),
  refused(
    'unsupported',
    undefined,
    migrate([{ op: 'move', table: 'products', path: ['variants', '*', 'label'], to: ['label'] }]),
  ),
  refused('not_found', undefined, migrate([{ op: 'remove', table: 'products', path: ['title', '*', 'width'] }])),
  put('products', 'hat', { title: 'Hat', box: { width: 3 }, variants: [variant('0', 'hat-one', 'one')] }),
  refused('data_loss', [{ table: 'products', id: 'hat' }], migrate(OPS)),
  migrate(OPS, { allowLoss: true }),
  see(draft(), 'products', 'boot', {
    title: 'Boot',
    box: { width: 1, height: 5 },
    variants: [
      { price: 10, stock: 0, meta: { label: 'small' } },
      { price: 2.5, stock: 0, meta: { label: 'big' } },
    ],
  }),
  see(draft(), 'products', 'cap', { title: 'Cap', box: { width: 2, height: 5 }, variants: [] }),
  log(draft(), 'products', [
    {
      g: 1,
      ops: [
        { op: 'cast', id: '+', path: ['variants', '*', 'price'], to: 'number' },
        { op: 'add', id: '+', path: ['variants', '*', 'stock'], schema: num, default: 0 },
        { op: 'move', id: '+', path: ['variants', '*', 'label'], to: ['variants', '*', 'meta', 'label'] },
        { op: 'remove', id: '+', path: ['variants', '*', 'sku'] },
        { op: 'add', id: '+', path: ['box', 'height'], schema: num, default: 5 },
      ],
      loss: 1,
    },
  ]),
  commit(),
]);

// An address is required in `to`, optional in `cc`, nullable in `bcc`, the items of an optional `via`, and the
// definition itself in `from`.
const box = obj({ street: str });
const zip = (path: string[]) => ({ op: 'add', table: 'mail', path, schema: num, default: 0 });
chain('absent optional parents: add, move and cast under them leave the row without them', [
  def('Box', box),
  table('mail', {
    ...obj({ to: box, cc: box, bcc: { ...box, type: ['object', 'null'] }, via: arr(box), from: use('Box') }),
    required: ['to', 'bcc'],
  }),
  put('mail', 'note', { to: { street: '1' }, bcc: null }),
  put('mail', 'letter', {
    to: { street: '1' },
    cc: { street: '2' },
    bcc: { street: '3' },
    via: [{ street: '4' }],
    from: { street: '5' },
  }),
  commit(),
  migrate([zip(['to', 'zip']), zip(['cc', 'zip']), zip(['bcc', 'zip']), zip(['via', '*', 'zip'])]),
  rows(draft(), 'mail', {
    note: { to: { street: '1', zip: 0 }, bcc: null },
    letter: {
      to: { street: '1', zip: 0 },
      cc: { street: '2', zip: 0 },
      bcc: { street: '3', zip: 0 },
      via: [{ street: '4', zip: 0 }],
      from: { street: '5' },
    },
  }),
  revert(),
  migrate([
    { op: 'move', table: 'mail', path: ['cc', 'street'], to: ['cc', 'line'] },
    { op: 'cast', table: 'mail', path: ['bcc', 'street'], to: 'number' },
    { op: 'move', table: 'mail', path: ['via', '*', 'street'], to: ['via', '*', 'line'] },
    { op: 'cast', definition: 'Box', path: ['street'], to: 'number' },
  ]),
  rows(draft(), 'mail', {
    note: { to: { street: '1' }, bcc: null },
    letter: { to: { street: '1' }, cc: { line: '2' }, bcc: { street: 3 }, via: [{ line: '4' }], from: { street: 5 } },
  }),
]);

chain('casts: strict refuses naming rows; lenient takes the default or else; the preview counts and writes nothing', [
  table('products', obj({ price: { type: 'string', default: '' }, note: str })),
  putMany('products', [
    { id: 'pen', data: { price: '5', note: 'in-stock' } },
    { id: 'gift-card', data: { price: 'n/a', note: 'in-stock' } },
  ]),
  commit(),
  refused(
    'cast_failed',
    [{ table: 'products', id: 'gift-card' }],
    migrate([{ op: 'cast', table: 'products', path: ['price'], to: 'number' }]),
  ),
  refused(
    'cast_failed',
    [{ table: 'products', id: 'gift-card' }],
    migrate([
      { op: 'cast', table: 'products', path: ['price'], to: 'number' },
      { op: 'remove', table: 'products', path: ['price'] },
    ]),
  ),
  migrate([{ op: 'cast', table: 'products', path: ['price'], to: 'number' }], { cast: 'lenient' }),
  rows(draft(), 'products', { pen: { price: 5, note: 'in-stock' }, 'gift-card': { price: 0, note: 'in-stock' } }),
  revert(),
  migrate([{ op: 'cast', table: 'products', path: ['price'], to: 'number', else: -1 }]),
  see(draft(), 'products', 'gift-card', { price: -1, note: 'in-stock' }),
  log(draft(), 'products', [{ g: 1, ops: [{ op: 'cast', id: '+', path: ['price'], to: 'number', else: -1 }] }]),
  revert(),
  put('products', 'pen', { price: '5', note: 'pending' }),
  migrate([{ op: 'remove', table: 'products', path: ['note'] }], { dry: true }),
  result({ ops: [{ op: 'remove', table: 'products', path: ['note'] }], changed: [2], failing: [], loss: [1] }),
  see(draft(), 'products', 'pen', { price: '5', note: 'pending' }),
]);

chain('documents: saves in one Draft are one migration; nodes keep ids by path; a patch move renames in place', [
  table('products', obj({ name: str, price: num, qty: int })),
  putMany('products', [
    { id: 'pen', data: { name: 'Pen', price: 10, qty: 2 } },
    { id: 'ink', data: { name: 'Ink', price: 5, qty: 1 } },
  ]),
  commit(),
  setSchema('products', {
    ...obj({ name: str, price: num, qty: int, label: str }),
    'x-order': ['name', 'price', 'qty', 'label'],
  }),
  see(draft(), 'products', 'pen', { name: 'Pen', price: 10, qty: 2, label: '' }),
  refused(
    'unsupported',
    undefined,
    patchSchema('products', [{ op: 'test', path: '/properties/qty/type', value: 'integer' }]),
  ),
  refused(
    'unsupported',
    undefined,
    patchSchema('products', [{ op: 'copy', from: '/properties/name', path: '/properties/extra' }]),
  ),
  refused('invalid_data', undefined, patchSchema('products', [{ op: 'remove', path: '/properties/missing-field' }])),
  refused(
    'invalid_data',
    undefined,
    patchSchema('products', [{ op: 'add', path: '/properties/extra', value: { ...str, 'x-id': 'made-up' } }]),
  ),
  patchSchema('products', [
    { op: 'move', from: '/properties/price', path: '/properties/cost' },
    { op: 'replace', path: '/properties/qty/type', value: 'string' },
    { op: 'add', path: '/properties/cost/minimum', value: 0 },
  ]),
  order(draft(), 'products', ['name', 'cost', 'qty', 'label']),
  see(draft(), 'products', 'ink', { name: 'Ink', cost: 5, qty: '1', label: '' }),
  refused(
    'invalid_data',
    undefined,
    put('products', 'negative-cost', { name: 'extra', cost: -1, qty: '1', label: '' }),
  ),
  refused('migration_pending', undefined, migrate([{ op: 'remove', table: 'products', path: ['label'] }])),
  refused('incomplete_selection', [{ table: 'products' }], commit({ select: [{ table: 'products', id: 'pen' }] })),
  commit(),
  setSchema('products', obj({ name: str, cost: { ...num, minimum: 0 }, qty: str, label: str }), { dry: true }),
  result({ ops: [], changed: [], failing: [], loss: [] }),
  patchSchema('products', [{ op: 'replace', path: '/x-order', value: ['label', 'name', 'cost', 'qty'] }]),
  order(draft(), 'products', ['label', 'name', 'cost', 'qty']),
  diff(head(), draft(), ['changed products']),
]);

chain('migration log: an entry per save and touched table; definition ops placed at its uses; a plugin edit keeps it', [
  def('Money', obj({ amount: num, cur: str })),
  table('kinds', obj({ name: str })),
  table('items', obj({ name: str, weight: num, price: use('Money'), postage: use('Money'), group: link('kinds') })),
  table('labels', obj({ kind: str })),
  put('kinds', 'tools', { name: 'Tools' }),
  put('items', 'hammer', {
    name: 'Hammer',
    weight: 1,
    price: { amount: 1, cur: 'EUR' },
    postage: { amount: 2, cur: 'USD' },
    group: 'tools',
  }),
  commit(),
  migrate([
    { op: 'move', table: 'items', path: ['name'], to: ['title'] },
    { op: 'add', table: 'labels', path: ['rank'], schema: num, default: 0 },
  ]),
  setSchema('items', obj({ title: str, price: use('Money'), postage: use('Money'), group: link('kinds') }), {
    allowLoss: true,
  }),
  patchSchema('items', [
    { op: 'add', path: '/properties/stock', value: num },
    { op: 'add', path: '/required/-', value: 'stock' },
  ]),
  log(draft(), 'labels', [{ g: 1, ops: [{ op: 'add', id: '+', path: ['rank'], schema: num, default: 0 }] }]),
  commit(),
  migrate([{ op: 'move', definition: 'Money', path: ['cur'], to: ['currency'] }]),
  patchSchema('items', [{ op: 'move', from: '/properties/title', path: '/properties/heading' }]),
  patchSchema('items', [{ op: 'move', from: '/properties/heading', path: '/properties/title' }]),
  renameTable('kinds', 'sorts'),
  schema(
    draft(),
    'items',
    obj({ title: str, price: use('Money'), postage: use('Money'), group: link('sorts'), stock: num }),
  ),
  log(draft(), 'items', [
    { g: 1, ops: [{ op: 'move', id: '+', path: ['name'], to: ['title'] }] },
    { g: 2, ops: [{ op: 'remove', id: '+', path: ['weight'] }] }, // weight equals the Head's: no loss
    { g: 3, ops: [{ op: 'add', id: '+', path: ['stock'], schema: num, default: 0 }] },
    {
      g: 4,
      ops: [
        { op: 'move', id: '+', path: ['price', 'cur'], to: ['price', 'currency'] },
        { op: 'move', id: '+', path: ['postage', 'cur'], to: ['postage', 'currency'] },
      ],
    },
    { g: 5, ops: [{ op: 'move', id: '+', path: ['title'], to: ['heading'] }] },
    { g: 6, ops: [{ op: 'move', id: '+', path: ['heading'], to: ['title'] }] },
  ]),
  put('labels', 'tag', { kind: 'tools', rank: 0 }),
  patchSchema('labels', [{ op: 'replace', path: '/properties/kind', value: link('sorts') }]),
  log(draft(), 'labels', [
    { g: 1, ops: [{ op: 'add', id: '+', path: ['rank'], schema: num, default: 0 }] },
    { g: 7, ops: [{ op: 'encode', id: '+', path: ['kind'], target: '+' }] },
  ]),
  see(draft(), 'items', 'hammer', {
    title: 'Hammer',
    price: { amount: 1, currency: 'EUR' },
    postage: { amount: 2, currency: 'USD' },
    group: 'tools',
    stock: 0,
  }),
]);

// Regression: the document reaches tree.ts `identify` through the job's jsonb arguments (keys ordered by
// length: ["qty", "name", ...]); the job's input now carries x-order as written (features/migration/job.ts `withOrder`).
chain('documents: a save without x-order lists new members in the order the document writes them', [
  table('products', obj({ name: str, price: num, qty: int })),
  setSchema('products', obj({ name: str, price: num, qty: int, label: str })),
  order(draft(), 'products', ['name', 'price', 'qty', 'label']),
]);

// Regression: a migration keeps the version of a row it leaves as it was, also a committed row of a table it changes.
chain('migrations: a row the migration does not change keeps its version (committed, in a changed table)', [
  table('books', { ...obj({ title: str }), properties: { title: str, subtitle: str } }),
  put('books', 'dune', { title: 'Dune' }, { label: 'dune-as-read' }),
  put('books', 'emma', { title: 'Emma', subtitle: 'A Novel' }, { label: 'emma-as-read' }),
  commit(),
  migrate([{ op: 'remove', table: 'books', path: ['subtitle'] }]),
  put('books', 'dune', { title: 'Dune II' }, { expect: 'dune-as-read' }),
  refused(
    'conflict',
    [{ table: 'books', id: 'emma' }],
    put('books', 'emma', { title: 'Emma II' }, { expect: 'emma-as-read' }),
  ),
]);

// Regression and feature tests (counted apart): loss consent, moves and document saves, to the end of the file.
// A value the Head holds is committed, never a loss: a row edited in another field, a row a first save rewrote.
chain('a step that erases only committed values needs no consent; a value edited in the Draft does', [
  table('books', obj({ title: str, pages: num })),
  putMany('books', [
    { id: 'dune', data: { title: 'Dune', pages: 1 } },
    { id: 'emma', data: { title: 'Emma', pages: 2 } },
  ]),
  commit(),
  put('books', 'dune', { title: 'Dune', pages: 10 }),
  migrate([{ op: 'remove', table: 'books', path: ['title'] }]),
  rows(draft(), 'books', { dune: { pages: 10 }, emma: { pages: 2 } }),
  revert(),
  migrate([{ op: 'add', table: 'books', path: ['genre'], schema: str, default: 'novel' }]),
  setSchema('books', obj({ pages: num, genre: str })),
  rows(draft(), 'books', { dune: { pages: 1, genre: 'novel' }, emma: { pages: 2, genre: 'novel' } }),
  revert(),
  put('books', 'emma', { title: 'Emma II', pages: 2 }),
  refused('data_loss', [{ table: 'books', id: 'emma' }], migrate([{ op: 'remove', table: 'books', path: ['title'] }])),
]);

// A move stays in its array item or dictionary value (into one: unsupported); a null parent of its target is as an
// absent one: created, then the row validates (an absent parent with other required members: invalid_data).
const open = { type: ['object', 'null'], additionalProperties: false, required: [], properties: {} };
const orders = obj({ note: str, items: arr(obj({ sku: str })), rates: { type: 'object', additionalProperties: num } });
const moveNote = (to: string[]) => migrate([{ op: 'move', table: 'orders', path: ['note'], to }]);
chain('a move into array items or dictionary values is unsupported; into a null parent it creates the parent', [
  table('orders', { ...orders, properties: { ...orders.properties, extra: open, card: obj({ name: str }) } }), // both optional
  put('orders', 'first', { note: 'urgent', items: [{ sku: 'pen' }], rates: { usd: 1 }, extra: null }),
  commit(),
  refused('unsupported', undefined, moveNote(['items', '*', 'note'])),
  refused('unsupported', undefined, moveNote(['rates', '*', 'note'])),
  refused('invalid_data', [{ table: 'orders', id: 'first' }], moveNote(['card', 'note'])),
  moveNote(['extra', 'note']),
  see(draft(), 'orders', 'first', { items: [{ sku: 'pen' }], rates: { usd: 1 }, extra: { note: 'urgent' } }),
]);

// Document saves.
const lid = obj({ title: str });
const items = (fields: Record<string, object>) => obj({ title: str, qty: int, tags: str, box: lid, ...fields });
const pen = (more: object) => ({ title: 'Pen', qty: 2, tags: 'red', box: { title: 'small' }, ...more });
chain(
  'document save: an id-free node at a stored place is that node; a type change is a cast; a rename is remove + add',
  [
    table('items', obj({ title: str, qty: str, tags: str, box: lid })),
    put('items', 'pen', { ...pen({}), qty: '2' }),
    put('items', 'ink', { title: 'Ink', qty: 'n/a', tags: 'blue', box: { title: 'big' } }),
    commit(),
    setSchema('items', obj({ title: str, qty: str, tags: str, box: lid }), { dry: true }),
    result({ ops: [], changed: [], failing: [], loss: [] }),
    refused('cast_failed', [{ table: 'items', id: 'ink' }], setSchema('items', items({}))),
    setSchema('items', items({}), { cast: 'lenient' }),
    setSchema('items', items({ stock: num })),
    put('items', 'pen', pen({ stock: 5 })),
    setSchema('items', items({ stock: num, note: str })),
    rows(draft(), 'items', {
      pen: pen({ stock: 5, note: '' }),
      ink: { title: 'Ink', qty: 0, tags: 'blue', box: { title: 'big' }, stock: 0, note: '' },
    }),
    commit(),
    setSchema('items', obj({ name: str, qty: int, tags: lid, box: lid, stock: num, note: str }), { dry: true }),
    result({
      ops: [
        { op: 'remove', table: 'items', path: ['tags'] },
        { op: 'remove', table: 'items', path: ['title'] },
        { op: 'add', table: 'items', path: ['name'], schema: str, default: '' },
        { op: 'add', table: 'items', path: ['tags'], schema: lid, default: { title: '' } },
      ],
      changed: [2, 2, 2, 2],
      failing: [],
      loss: [0, 0, 0, 0],
    }),
    setSchema('items', readBack({ title: 'heading' }, { title: str })),
    see(draft(), 'items', 'pen', { ...pen({ stock: 5, note: '' }), heading: 'Pen', title: '' }),
    setSchema('items', readBack({}, { size: int })),
    see(draft(), 'items', 'pen', { ...pen({ stock: 5, note: '' }), heading: 'Pen', title: '', size: 0 }),
  ],
);

chain(
  'setSchema: an add without default takes the empty value; createTable issues every x-id; a save as stored holds nothing',
  [
    table('items', obj({ title: str })),
    put('items', 'pen', { title: 'Pen' }),
    setSchema('items', obj({ title: str })),
    migrate([{ op: 'add', table: 'items', path: ['size'], schema: obj({ width: int, unit: str }) }]),
    see(draft(), 'items', 'pen', { title: 'Pen', size: { width: 0, unit: '' } }),
    refused('invalid_data', undefined, table('labels', obj({ text: { ...str, 'x-id': 'mine' } }))),
    tables(draft(), ['items']),
  ],
);

// Coverage gaps: a field added by a document save takes its type's empty value (the model
// has no empty value of a union: literals decide).
chain(
  'schema save: a union added without a default gives every row the empty value of its first arm',
  [
    table('players', obj({ name: str })),
    put('players', 'ann', { name: 'Ann' }),
    setSchema('players', obj({ name: str, score: { oneOf: [num, str] } })),
    see(draft(), 'players', 'ann', { name: 'Ann', score: 0 }),
  ],
  { model: false },
);

// A document save that renames a field without its x-id removes the old field and adds the new one: a value edited
// in the Draft is lost, and the save is refused without consent.
chain('document save: a field renamed without its x-id loses a value edited in the Draft; refused without consent', [
  table('books', obj({ title: str })),
  put('books', 'dune', { title: 'Dune' }),
  commit(),
  put('books', 'dune', { title: 'Dune Messiah' }),
  refused('data_loss', [{ table: 'books', id: 'dune' }], setSchema('books', obj({ name: str }))),
  setSchema('books', obj({ name: str }), { allowLoss: true }),
  see(draft(), 'books', 'dune', { name: '' }),
]);

chain('schema save: a document equal to the stored one, or no ops, starts no job and leaves the Draft as it was', [
  table('items', obj({ title: str })),
  put('items', 'pen', { title: 'Pen' }),
  draftVersion('main', 'before-saves'),
  setSchema('items', obj({ title: str })),
  result({ ops: [], changed: [], failing: [], loss: [] }),
  setSchema('items', obj({ title: str }), { dry: true }),
  migrate([]),
  finishedJobs('main', []),
  as({ expectDraft: '#before-saves' }, put('items', 'cup', { title: 'Cup' })),
]);

// A row is an object: a table's row schema that is not one is refused, at creation and by every save (the model does
// not check the root's type).
chain(
  'a table whose row schema is not an object is refused at createTable and by a table or definition save',
  [
    refused('invalid_data', undefined, table('counts', int)),
    refused('invalid_data', undefined, table('maybe', { type: ['object', 'null'], properties: {} })),
    table('items', obj({ title: str })),
    put('items', 'pen', { title: 'Pen' }),
    refused('invalid_data', undefined, setSchema('items', int)),
    refused('invalid_data', undefined, patchSchema('items', [{ op: 'replace', path: '/type', value: 'integer' }])),
    def('box', obj({ label: str })),
    table('boxes', use('box')), // a root that is a definition: its save may not make the root another type
    refused('invalid_data', undefined, setDef('box', int)),
    refused('invalid_data', undefined, patchDef('box', [{ op: 'replace', path: '/type', value: 'integer' }])),
    tables(draft(), ['boxes', 'items']),
    see(draft(), 'items', 'pen', { title: 'Pen' }),
  ],
  { model: false },
);
