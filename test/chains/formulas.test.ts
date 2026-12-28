// Formulas with literals (not modelled): row formulas in item scope, failed formulas and their notes, forward hops and
// backlink aggregates across rows, recompute in the call or by a recompute job, formulas following migrations.
import { chain } from '../dsl/run.ts';
import {
  commit,
  copy,
  count,
  diff,
  draft,
  fork,
  head,
  history,
  jobs,
  merge,
  migrate,
  note,
  nowait,
  patch,
  on,
  patchMany,
  patchSchema,
  put,
  putMany,
  query,
  refused,
  remove,
  removeMany,
  rename,
  renameTable,
  rows,
  search,
  see,
  setSchema,
  settle,
  table,
} from '../dsl/actions.ts';
import { arr, formula as computed, link, num, obj, str } from '../dsl/schema.ts';

const formula = (expression: string, type: string | string[] = 'number') => computed(expression, { type });
const nullableNumber = { type: ['number', 'null'] };
const err = (path: (string | number)[], reason: string, from?: object) => ({ path, reason, ...(from && { from }) });
const errors = (...e: object[]) => ({ 'x-formula': { errors: e } });
// Where an `upstream` failure began: a field of this row, or the link (or the referrers) it came through.
const began = (place: string, reason: string) => ({ place, reason });
const through = (link: string, cause: object) => ({ through: link, cause });
const overCap = { reason: 'limit', cap: 1000 }; // more referrers than one row reads
const many = (n: number, data: (i: number) => object, id = (i: number) => `m${String(i).padStart(4, '0')}`) =>
  Array.from({ length: n }, (_, i) => ({ id: id(i), data: data(i) }));

chain(
  'row formulas: item scope (@index, @count, @outer.@index, @prev, @parent), sums of sums; shapes refused at save',
  [
    table(
      'runs',
      obj({
        rate: num,
        lines: arr(
          obj({
            amount: num,
            position: formula('@index + 1'),
            last: formula('@index == @count - 1', 'boolean'),
            running: formula('if(@index == 0, amount, @prev.running + amount)'),
            carry: formula('coalesce(@prev.carry, 0) + amount'),
            scaled: formula('amount * @parent.rate'),
            sub: arr(obj({ code: formula('@outer.@index * 10 + @index') })),
          }),
        ),
        groups: arr(obj({ items: arr(obj({ value: num })), subtotal: formula('sum(items[*].value)') })),
        total: formula('sum(groups[*].subtotal)'),
      }),
    ),
    put('runs', 'march', {
      rate: 2,
      lines: [
        { amount: 5, sub: [{}, {}], running: 99, carry: 50 }, // computed values sent are ignored
        { amount: 7, sub: [{}] },
        { amount: 9, sub: [] },
      ],
      groups: [{ items: [{ value: 1 }, { value: 2 }] }, { items: [{ value: 10 }] }, { items: [] }],
    }),
    put('runs', 'march', {
      rate: 3,
      lines: [9, 5, 7].map((amount) => ({ amount, sub: [], carry: 90 })),
      groups: [{ items: [{ value: 4 }] }],
    }),
    see(draft(), 'runs', 'march', {
      rate: 3,
      lines: [
        { amount: 9, position: 1, last: false, running: 9, carry: 9, scaled: 27, sub: [] },
        { amount: 5, position: 2, last: false, running: 14, carry: 14, scaled: 15, sub: [] },
        { amount: 7, position: 3, last: true, running: 21, carry: 21, scaled: 21, sub: [] },
      ],
      groups: [{ items: [{ value: 4 }], subtotal: 4 }],
      total: 4,
    }),
    refused(
      'unsupported',
      undefined,
      table('refused', obj({ choice: { ...obj({ value: formula('1') }), enum: [{ value: 1 }] } })),
    ),
    refused(
      'unsupported',
      undefined,
      table('refused', obj({ list: { ...arr(obj({ value: formula('1') })), uniqueItems: true } })),
    ),
    refused('invalid_data', undefined, table('refused', obj({ value: { ...formula('1'), minimum: 0 } }))),
    refused('invalid_data', undefined, table('refused', obj({ name: str, twice: formula('name * 2') }))), // a type error
    refused(
      'invalid_data',
      undefined,
      table('refused', obj({ value: computed('1', { type: 'number', default: null }) })),
    ),
    refused(
      'invalid_data',
      undefined,
      table(
        'refused',
        obj({
          list: arr(
            obj({
              quantity: nullableNumber,
              prior: formula('if(isnull(quantity), 0, @index == 0, 0, @prev.quantity)'),
            }),
          ),
        }),
      ),
    ),
  ],
);

chain('a failed formula never refuses the write: its fallback and a note per occurrence, upstream ones too', [
  table(
    'splits',
    obj({
      lines: arr(
        obj({
          qty: num,
          den: num,
          amount: formula('qty / den'),
          withDefault: computed('qty / den', { type: 'number', default: -1 }),
          running: formula('if(@index == 0, amount, @prev.running + amount)'),
        }),
      ),
      total: formula('sum(lines[*].amount)'),
      half: formula('floor(total / 4)', 'integer'),
    }),
  ),
  put('splits', 'shares', {
    lines: [
      { qty: 1, den: 1 },
      { qty: 1, den: 0 },
      { qty: 2, den: 1 },
    ],
  }),
  see(draft(), 'splits', 'shares', {
    lines: [
      { qty: 1, den: 1, amount: 1, withDefault: 1, running: 1 },
      { qty: 1, den: 0, amount: 0, withDefault: -1, running: 0 },
      { qty: 2, den: 1, amount: 2, withDefault: 2, running: 0 },
    ],
    total: 0,
    half: 0,
  }),
  note(
    draft(),
    'splits',
    'shares',
    errors(
      err(['half'], 'upstream', began('lines[1].amount', 'division-by-zero')),
      err(['lines', 1, 'amount'], 'division-by-zero'),
      err(['lines', 1, 'running'], 'upstream', began('lines[1].amount', 'division-by-zero')),
      err(['lines', 1, 'withDefault'], 'division-by-zero'),
      err(['lines', 2, 'running'], 'upstream', began('lines[1].amount', 'division-by-zero')),
      err(['total'], 'upstream', began('lines[1].amount', 'division-by-zero')),
    ),
  ),
  put('splits', 'shares', {
    lines: [
      { qty: 1, den: 1 },
      { qty: 6, den: 2 },
    ],
  }),
  see(draft(), 'splits', 'shares', {
    lines: [
      { qty: 1, den: 1, amount: 1, withDefault: 1, running: 1 },
      { qty: 6, den: 2, amount: 3, withDefault: 3, running: 4 },
    ],
    total: 4,
    half: 1,
  }),
  note(draft(), 'splits', 'shares', null),
  table('ratios', obj({ num: num, den: num, ratio: formula('num / den') })),
  putMany('ratios', [{ id: 'sample', data: { num: 1, den: 1 } }]),
  commit(),
  put('ratios', 'sample', { num: 1, den: 0 }),
  put('ratios', 'sample', { num: 1, den: 1 }), // the note set and cleared: the row is as at Head
  refused('no_changes', undefined, commit({ select: [{ table: 'ratios', id: 'sample' }] })),
  table('removed-formula', obj({ num: num, den: num, ratio: formula('num / den') })),
  put('removed-formula', 'sample', { num: 1, den: 0 }),
  commit(),
  migrate([{ table: 'removed-formula', op: 'remove', path: ['ratio'] }]), // the last formula of the table: no note is left
  note(draft(), 'removed-formula', 'sample', null),
]);

const id = { $ref: 'builtin:id' }; // a system field: the id of the row, read through a link
const products = obj({ code: id, cost: num, units: num, price: formula('cost / units'), category: link('categories') });
const orderLine = obj({
  product: link('products'),
  qty: num,
  sku: formula('product.code', 'string'),
  unit: formula('product.price'),
  discount: formula('product.category.discount'),
});
chain('forward hops (from array items too) follow writes of several sources at once, renames and failures', [
  table('categories', obj({ discount: num })),
  table('products', products),
  table('orders', obj({ lines: arr(orderLine), total: formula('sum(lines[*].unit)') })),
  put('categories', 'fruit', { discount: 0.5 }),
  putMany('products', [
    { id: 'apple', data: { cost: 1, units: 1, category: 'fruit' } },
    { id: 'banana', data: { cost: 2, units: 1, category: 'fruit' } },
    { id: 'cherry', data: { cost: 3, units: 1, category: 'fruit' } },
  ]),
  put('orders', 'first', {
    lines: [
      { product: 'apple', qty: 1 },
      { product: 'banana', qty: 2 },
    ],
  }),
  put('orders', 'second', { lines: [{ product: 'cherry', qty: 1 }] }),
  put('orders', 'third', { lines: [{ product: 'banana', qty: 1 }] }), // only the second source of the write below
  refused('unsupported', undefined, patch('orders', 'third', [{ op: 'replace', path: '/total', value: 1 }])),
  commit(),
  putMany('products', [
    { id: 'apple', data: { cost: 10, units: 1, category: 'fruit' } },
    { id: 'banana', data: { cost: 20, units: 1, category: 'fruit' } },
  ]),
  put('categories', 'fruit', { discount: 0.25 }),
  rename('products', 'cherry', 'cherry-red'),
  rows(draft(), 'orders', {
    first: {
      lines: [
        { product: 'apple', qty: 1, sku: 'apple', unit: 10, discount: 0.25 },
        { product: 'banana', qty: 2, sku: 'banana', unit: 20, discount: 0.25 },
      ],
      total: 30,
    },
    second: { lines: [{ product: 'cherry-red', qty: 1, sku: 'cherry-red', unit: 3, discount: 0.25 }], total: 3 },
    third: { lines: [{ product: 'banana', qty: 1, sku: 'banana', unit: 20, discount: 0.25 }], total: 20 },
  }),
  diff(head(), draft(), [
    'changed categories/fruit',
    'changed orders/first',
    'changed orders/second',
    'changed orders/third',
    'changed products/apple',
    'changed products/banana',
    'changed products/cherry-red renamed from cherry unmodified',
  ]),
  put('products', 'apple', { cost: 1, units: 0, category: 'fruit' }),
  note(
    draft(),
    'orders',
    'first',
    errors(
      err(['lines', 0, 'unit'], 'upstream', through('lines[0].product', { reason: 'division-by-zero' })),
      err(['total'], 'upstream', through('lines[0].product', { reason: 'division-by-zero' })),
    ),
  ),
  put('products', 'apple', { cost: 0, units: 1, category: 'fruit' }), // price 0, equal to the fallback: the note clears
  note(draft(), 'orders', 'first', null),
]);

chain('aggregates over backlinks: count, sum, join in creation order; a relinked child updates both parents', [
  table('parents', obj({ name: str })),
  table('kids', obj({ kidId: id, parent: link('parents'), qty: num, divisor: num, amount: formula('qty / divisor') })),
  migrate([
    {
      table: 'parents',
      op: 'add',
      path: ['children'],
      schema: formula('count(@referrers(kids.parent)[*])'),
      default: 0,
    },
    {
      table: 'parents',
      op: 'add',
      path: ['total'],
      schema: formula('sum(@referrers(kids.parent)[*].amount)'),
      default: 0,
    },
    {
      table: 'parents',
      op: 'add',
      path: ['ids'],
      schema: formula('join(@referrers(kids.parent)[*].kidId, ",")', 'string'),
      default: '',
    },
  ]),
  putMany(
    'parents',
    ['ann', 'bob', 'big-family'].map((id) => ({ id, data: { name: id } })),
  ),
  put('kids', 'zz', { parent: 'bob', qty: 1, divisor: 1 }),
  put('kids', 'aa', { parent: 'bob', qty: 2, divisor: 1 }),
  see(draft(), 'parents', 'bob', { name: 'bob', children: 2, total: 3, ids: 'zz,aa' }), // creation order, not id order
  put('kids', 'moved', { parent: 'ann', qty: 4, divisor: 1 }),
  put('kids', 'moved', { parent: 'bob', qty: 4, divisor: 1 }), // relinked: p and q both follow
  put('kids', 'failing', { parent: 'ann', qty: 1, divisor: 0 }),
  rows(draft(), 'parents', {
    'big-family': { name: 'big-family', children: 0, total: 0, ids: '' },
    ann: { name: 'ann', children: 1, total: 0, ids: 'failing' },
    bob: { name: 'bob', children: 3, total: 7, ids: 'zz,aa,moved' },
  }),
  note(
    draft(),
    'parents',
    'ann',
    errors(err(['total'], 'upstream', through('@referrers(kids.parent)', { reason: 'division-by-zero' }))),
  ),
  commit(),
  remove('kids', 'failing'),
  refused(
    'incomplete_selection',
    [{ table: 'parents', id: 'ann' }],
    commit({ select: [{ table: 'kids', id: 'failing' }] }),
  ),
  putMany(
    'kids',
    many(1001, () => ({ parent: 'big-family', qty: 1, divisor: 1 })),
  ), // more than 1,000 inputs: the fallback, noted
  note(
    draft(),
    'parents',
    'big-family',
    errors(
      ...['children', 'ids', 'total'].map((f) => err([f], 'upstream', through('@referrers(kids.parent)', overCap))),
    ),
  ),
  remove('kids', 'm1000'),
  putMany(
    'parents',
    ['big-family', 'ann', 'bob'].map((id) => ({ id, data: { name: id } })),
  ), // recomputed together: a limit per row
  // the kids of big-family were created by one call: they come in a fixed order, not by id
  query(draft(), 'parents', { where: { data: { path: 'children', equals: 1000 } } }, ['big-family']),
  query(draft(), 'parents', { where: { data: { path: 'total', equals: 1000 } } }, ['big-family']),
  see(draft(), 'parents', 'ann', { name: 'ann', children: 0, total: 0, ids: '' }),
  see(draft(), 'parents', 'bob', { name: 'bob', children: 3, total: 7, ids: 'zz,aa,moved' }),
  copy('kids', 'aa', 'ab'), // a copy is a new referrer
  see(draft(), 'parents', 'bob', { name: 'bob', children: 4, total: 9, ids: 'zz,aa,moved,ab' }),
]);

chain(
  'dependants: 500 recomputed in the call; 501 by a recompute job (old values until it ends; the same values and notes)',
  [
    table('products', obj({ cost: num, units: num, price: formula('cost / units') })),
    table('lines', obj({ product: link('products'), unit: formula('product.price') })),
    settle(), // the link's index builds in a job of its own (createTable's `pending`)
    putMany('products', [
      { id: 'many', data: { cost: 1, units: 1 } },
      { id: 'one', data: { cost: 1, units: 1 } },
    ]),
    putMany(
      'lines',
      many(500, () => ({ product: 'many' })),
    ),
    put('lines', 'single', { product: 'one' }),
    put('products', 'many', { cost: 2, units: 1 }),
    jobs('main', []),
    see(draft(), 'lines', 'm0499', { product: 'many', unit: 2 }),
    put('lines', 'm0500', { product: 'many' }),
    put('products', 'many', { cost: 1, units: 0 }),
    jobs('main', ['recompute']),
    see(draft(), 'lines', 'm0000', { product: 'many', unit: 2 }), // before the job: the old values
    refused('job_pending', undefined, commit()),
    settle(),
    put('products', 'one', { cost: 1, units: 0 }), // in the call
    see(draft(), 'lines', 'm0500', { product: 'many', unit: 0 }),
    note(
      draft(),
      'lines',
      'm0500',
      errors(err(['unit'], 'upstream', through('product', { reason: 'division-by-zero' }))),
    ),
    note(
      draft(),
      'lines',
      'single',
      errors(err(['unit'], 'upstream', through('product', { reason: 'division-by-zero' }))),
    ),
    refused(
      'unsupported',
      undefined,
      nowait(patchMany('lines', { where: {} }, [{ op: 'copy', from: '/product', path: '/product' }])),
    ),
    nowait(
      patchMany('lines', { where: { data: { path: 'unit', equals: 99 } } }, [
        { op: 'replace', path: '/product', value: 'one' },
      ]),
    ),
    jobs('main', ['patchMany']), // no row, but a scan of a big table: a job
    settle(),
    nowait(patchMany('lines', { where: {} }, [{ op: 'replace', path: '/product', value: 'one' }])),
    jobs('main', ['patchMany']),
    refused('job_pending', undefined, migrate([{ table: 'lines', op: 'remove', path: ['unit'] }])),
    settle(),
    see(draft(), 'lines', 'm0000', { product: 'one', unit: 0 }),
    commit(),
    nowait(patchMany('lines', ['m0000', 'm0001'], [{ op: 'replace', path: '/product', value: 'many' }])), // a few: in the call
    jobs('main', []),
    nowait(migrate([{ table: 'lines', op: 'add', path: ['memo'], schema: str, default: '' }])),
    refused('job_pending', undefined, removeMany('lines', ['single'])),
    settle(),
    nowait(
      removeMany(
        'lines',
        many(501, () => ({})).map((r) => r.id),
      ),
    ),
    jobs('main', ['removeMany']),
    settle(),
    count(draft(), 'lines', {}, 1),
  ],
  { paused: true, scanLimit: 100 },
);

chain('notes and partial commits: a field published with its note; a selection takes what its computed values follow', [
  table('items', obj({ code: id, cost: num, units: num, price: formula('cost / units') })),
  table('lines', obj({ item: link('items'), unit: formula('item.price'), sku: formula('item.code', 'string') })),
  table('ratios', obj({ num: num, den: num, ratio: formula('num / den'), other: str })),
  putMany('items', [
    { id: 'free', data: { cost: 1, units: 0 } },
    { id: 'paid', data: { cost: 1, units: 1 } },
  ]),
  putMany('lines', [
    { id: 'free-line', data: { item: 'free' } },
    { id: 'paid-line', data: { item: 'paid' } },
  ]),
  put('ratios', 'sample', { num: 1, den: 1, other: 'first' }),
  commit(),
  put('ratios', 'sample', { num: 1, den: 0, other: 'second' }),
  commit({ select: [{ table: 'ratios', id: 'sample', path: ['den'] }] }),
  see(head(), 'ratios', 'sample', { num: 1, den: 0, ratio: 0, other: 'first' }),
  note(head(), 'ratios', 'sample', errors(err(['ratio'], 'division-by-zero'))),
  search(head(), 'first', {}, ['ratios/sample noted']), // a hit reads as `get` reads it
  put('items', 'free', { cost: 0, units: 1 }), // price 0, the fallback: rx keeps its value, its note clears
  diff(head(), draft(), ['changed items/free', 'changed lines/free-line unmodified', 'changed ratios/sample']),
  history(draft(), 'lines', 'free-line', ['draft changed', '? added']),
  refused(
    'incomplete_selection',
    [{ table: 'items', id: 'free' }],
    commit({ select: [{ table: 'lines', id: 'free-line' }] }),
  ),
  rename('items', 'paid', 'paid-renamed'),
  refused('incomplete_selection', undefined, commit({ select: [{ table: 'lines', id: 'paid-line' }] })),
]);

chain('merge: computed values are not compared; a merged row recomputes', [
  table('products', obj({ price: num })),
  table(
    'orders',
    obj({
      lines: arr(
        obj({ product: link('products'), qty: num, unit: formula('product.price'), amount: formula('unit * qty') }),
      ),
      total: formula('sum(lines[*].amount)'),
    }),
  ),
  putMany('products', [
    { id: 'apple', data: { price: 2 } },
    { id: 'banana', data: { price: 3 } },
  ]),
  put('orders', 'basket', {
    lines: [
      { product: 'apple', qty: 1 },
      { product: 'banana', qty: 1 },
    ],
  }),
  commit(),
  fork('price-change', head()),
  on('price-change', put('products', 'apple', { price: 10 }), commit()),
  put('orders', 'basket', {
    lines: [
      { product: 'apple', qty: 1 },
      { product: 'banana', qty: 5 },
    ],
  }),
  merge(head('price-change')),
  see(draft(), 'orders', 'basket', {
    lines: [
      { product: 'apple', qty: 1, unit: 10, amount: 10 },
      { product: 'banana', qty: 5, unit: 3, amount: 15 },
    ],
    total: 25,
  }),
]);

chain('formulas follow migrations by node identity: moved fields are rewritten, a new field under an old name is not', [
  table(
    'invoices',
    obj({
      rate: num,
      lines: arr(
        obj({
          qty: num,
          amount: formula('qty * @parent.rate'),
          run: formula('if(@index == 0, qty, @prev.run + qty)'),
          prevq: formula('if(@index == 0, 0, @prev.qty + qty)'),
        }),
      ),
    }),
  ),
  put('invoices', 'march', { rate: 2, lines: [{ qty: 1 }, { qty: 2 }] }),
  commit(),
  migrate([
    { table: 'invoices', op: 'move', path: ['rate'], to: ['fx'] },
    { table: 'invoices', op: 'move', path: ['lines', '*', 'qty'], to: ['lines', '*', 'units'] },
    { table: 'invoices', op: 'add', path: ['lines', '*', 'qty'], schema: num, default: 100 },
  ]),
  put('invoices', 'march', {
    fx: 3,
    lines: [
      { units: 1, qty: 0 },
      { units: 2, qty: 0 },
    ],
  }),
  see(draft(), 'invoices', 'march', {
    fx: 3,
    lines: [
      { units: 1, qty: 0, amount: 3, run: 1, prevq: 0 },
      { units: 2, qty: 0, amount: 6, run: 3, prevq: 3 },
    ],
  }),
  commit(),
  refused(
    'invalid_data',
    undefined,
    migrate([
      { table: 'invoices', op: 'remove', path: ['fx'] },
      { table: 'invoices', op: 'add', path: ['fx'], schema: num, default: 1 },
    ]),
  ), // a new field under the name an unchanged expression reads: it would read another field than before
  table('customers', obj({ name: str })),
  table('orders', obj({ customers: link('customers'), amount: num })),
  commit(),
  migrate([
    {
      table: 'customers',
      op: 'add',
      path: ['debt'],
      schema: formula('sum(@referrers(orders.customers)[*].amount)'),
      default: 0,
    },
  ]),
  put('customers', 'acme', { name: 'Acme' }),
  put('orders', 'first-order', { customers: 'acme', amount: 42 }),
  commit(),
  migrate([
    {
      table: 'customers',
      op: 'add',
      path: ['orders'],
      schema: obj({ customers: arr(obj({ amount: num })) }),
      default: { customers: [] },
    },
  ]), // a field named as the table read backwards: `@referrers(…)` cannot be mistaken for it
  see(draft(), 'customers', 'acme', { name: 'Acme', debt: 42, orders: { customers: [] } }),
  renameTable('orders', 'purchases'), // the expression reading it backwards follows
  put('purchases', 'second-order', { customers: 'acme', amount: 8 }),
  see(draft(), 'customers', 'acme', { name: 'Acme', debt: 50, orders: { customers: [] } }),
  table('boxes', obj({ qty: num, total: num, double: formula('qty * 2') })),
  put('boxes', 'crate', { qty: 2, total: 5 }),
  commit(),
  put('boxes', 'crate', { qty: 2, total: 9 }),
  refused(
    'data_loss',
    [{ table: 'boxes', id: 'crate' }],
    patchSchema('boxes', [{ op: 'replace', path: '/properties/total', value: formula('qty * 3') }]),
  ), // the field keeps its identity: a field made a formula
  patchSchema('boxes', [{ op: 'replace', path: '/properties/total', value: formula('qty * 3') }], { allowLoss: true }),
  commit(),
  patchSchema('boxes', [
    { op: 'move', from: '/properties/qty', path: '/properties/units' },
    { op: 'add', path: '/properties/qty', value: num },
    { op: 'replace', path: '/properties/double/x-with/expression', value: 'qty * 10' },
  ]),
  see(draft(), 'boxes', 'crate', { units: 2, qty: 0, total: 6, double: 0 }),
  refused(
    'unsupported',
    undefined,
    patchSchema('boxes', [
      { op: 'move', from: '/properties/units', path: '/properties/spare' },
      { op: 'move', from: '/properties/qty', path: '/properties/units' },
      { op: 'move', from: '/properties/spare', path: '/properties/qty' },
    ]),
  ), // two fields swapped in one save
]);

// Regression and feature tests (counted apart): coverage gaps, to the end of the file.
import { schema } from '../dsl/actions.ts';
// A read from the root through an array index is written again, index kept, when the array moves.
chain('formulas: a moved array read from the root by index is written again in the expression', [
  table(
    'orders',
    obj({
      lines: arr(obj({ amount: num })),
      summary: obj({ first: formula('coalesce(@row.lines[0].amount, 0) * 2') }),
    }),
  ),
  put('orders', 'first-order', { lines: [{ amount: 3 }, { amount: 4 }], summary: { first: 0 } }),
  migrate([{ op: 'move', table: 'orders', path: ['lines'], to: ['entries'] }]),
  schema(
    draft(),
    'orders',
    obj({
      summary: obj({ first: formula('coalesce(@row.entries[0].amount, 0) * 2') }),
      entries: arr(obj({ amount: num })),
    }),
  ),
  see(draft(), 'orders', 'first-order', { entries: [{ amount: 3 }, { amount: 4 }], summary: { first: 6 } }),
]);

// A change of more rows than one call writes (500) runs as a job: the dependants of its rows are recomputed in the job,
// before its switch.
chain('formulas: the dependants of a bulk job are recomputed inside it', [
  table('customers', obj({ discount: num })),
  table('orders', obj({ customer: link('customers'), price: num, net: formula('price - customer.discount') })),
  putMany(
    'customers',
    many(
      501,
      () => ({ discount: 5 }),
      (i) => (i ? `customer-${i}` : 'acme'),
    ),
  ),
  put('orders', 'first-order', { customer: 'acme', price: 100, net: 0 }),
  commit(),
  patchMany('customers', { where: {} }, [{ op: 'replace', path: '/discount', value: 10 }]),
  settle(),
  rows(draft(), 'orders', { 'first-order': { customer: 'acme', price: 100, net: 90 } }),
]);

// `@referrers(…)` lists rows in the order they were created, not by id: b, then a. A later write keeps a
// row's place; a sort field orders them, rows with an equal value in creation order.
chain('formulas: referrers come in creation order, which also breaks ties of a sort field', [
  table('parents', obj({ name: str })),
  table('kids', obj({ kidId: id, parent: link('parents'), rank: num })),
  migrate([
    {
      table: 'parents',
      op: 'add',
      path: ['created'],
      schema: formula('join(@referrers(kids.parent)[*].kidId, ",")', 'string'),
      default: '',
    },
    {
      table: 'parents',
      op: 'add',
      path: ['ranked'],
      schema: formula('join(@referrers(kids.parent, rank)[*].kidId, ",")', 'string'),
      default: '',
    },
  ]),
  put('parents', 'ann', { name: 'ann' }),
  put('kids', 'b', { parent: 'ann', rank: 1 }),
  put('kids', 'a', { parent: 'ann', rank: 1 }),
  put('kids', 'c', { parent: 'ann', rank: 0 }),
  see(draft(), 'parents', 'ann', { name: 'ann', created: 'b,a,c', ranked: 'c,b,a' }),
  put('kids', 'b', { parent: 'ann', rank: 2 }), // written again: still created first
  see(draft(), 'parents', 'ann', { name: 'ann', created: 'b,a,c', ranked: 'c,a,b' }),
]);

// `[0]` is the referrer created first and `[-1]` the one created last. Sorted by a field, rows without a value come
// first, so `[-1]` is the last real value and `[0]` a row without one.
chain('formulas: referrers sorted by a field put rows without a value first; [0] and [-1] by creation', [
  table('customers', obj({ name: str })),
  table('orders', obj({ orderId: id, customer: link('customers'), delivered: nullableNumber })),
  migrate(
    [
      ['first', '@referrers(orders.customer)[0].orderId'],
      ['last', '@referrers(orders.customer)[-1].orderId'],
      ['undelivered', '@referrers(orders.customer, delivered)[0].orderId'],
      ['lastDelivered', '@referrers(orders.customer, delivered)[-1].orderId'],
      ['byDelivery', 'join(@referrers(orders.customer, delivered)[*].orderId, ",")'],
    ].map(([path, expression]) => ({
      table: 'customers',
      op: 'add',
      path: [path],
      schema: formula(expression, ['string', 'null']),
      default: null,
    })),
  ),
  put('customers', 'ann', { name: 'ann' }),
  put('orders', 'b', { customer: 'ann', delivered: 5 }),
  put('orders', 'a', { customer: 'ann', delivered: null }),
  put('orders', 'c', { customer: 'ann', delivered: 3 }),
  see(draft(), 'customers', 'ann', {
    name: 'ann',
    first: 'b',
    last: 'c',
    undelivered: 'a',
    lastDelivered: 'b',
    byDelivery: 'a,c,b',
  }),
]);

// Sorted by a field, referrers are ranked by the value the formula reads there: a `builtin:id` field holds the row's id,
// a failed formula field has no value (not its fallback), and texts follow Unicode code points as the language does.
chain('formulas: referrers sorted by a system id, a failed field and texts beyond the basic plane', [
  table('parents', obj({ name: str })),
  table(
    'kids',
    obj({
      kidId: id,
      parent: link('parents'),
      label: str,
      divisor: num,
      score: computed('1 / divisor', { type: 'number', default: 5 }),
    }),
  ),
  migrate(
    [
      ['byId', 'join(@referrers(kids.parent, kidId)[*].kidId, ",")', 'string'],
      ['byLabel', 'join(@referrers(kids.parent, label)[*].kidId, ",")', 'string'],
      ['byScore', 'join(@referrers(kids.parent, score)[*].kidId, ",")', 'string'],
      [
        'labelsInOrder',
        '@referrers(kids.parent, label)[0].label < @referrers(kids.parent, label)[-1].label',
        ['boolean', 'null'],
      ],
    ].map(([path, expression, type]) => ({
      table: 'parents',
      op: 'add',
      path: [path],
      schema: formula(expression as string, type as string | string[]),
      default: null,
    })),
  ),
  put('parents', 'ann', { name: 'ann' }),
  put('parents', 'two', { name: 'two' }),
  put('kids', 'z', { parent: 'ann', label: '\u{10000}', divisor: 1 }),
  put('kids', 'a', { parent: 'ann', label: '\uF900', divisor: 0 }), // score fails: its fallback 5 is no value
  put('kids', 'm', { parent: 'ann', label: 'b', divisor: 2 }),
  put('kids', 'x', { parent: 'two', label: '\uF900', divisor: 1 }),
  put('kids', 'y', { parent: 'two', label: '\u{10000}', divisor: 1 }),
  see(draft(), 'parents', 'ann', {
    name: 'ann',
    byId: 'a,m,z',
    byLabel: 'm,a,z',
    byScore: 'a,m,z',
    labelsInOrder: true,
  }),
  see(draft(), 'parents', 'two', { name: 'two', byId: 'x,y', byLabel: 'x,y', byScore: 'x,y', labelsInOrder: true }),
]);

// The sort field of referrers is matched as a field: one written in backticks is the field it names, so a formula
// sorting by a field that reads it back is a cycle, and a nested field `a.b` is not the field named "a.b".
chain('formulas: a sort field of referrers is matched by its name, also one in backticks', [
  table('parents', obj({ name: str, p: num })),
  table(
    'kids',
    obj({
      parent: link('parents'),
      x: num,
      'sort rank': formula('parent.p'),
      'a.b': num,
      a: obj({ b: formula('@row.parent.p') }),
    }),
  ),
  refused(
    'invalid_data',
    undefined,
    setSchema('parents', obj({ name: str, p: formula('coalesce(@referrers(kids.parent, `sort rank`)[0].x, 0)') })),
  ),
  setSchema('parents', obj({ name: str, p: formula('coalesce(@referrers(kids.parent, `a.b`)[0].x, 0)') })),
  put('parents', 'ann', { name: 'ann' }),
  put('kids', 'k2', { parent: 'ann', x: 2, 'a.b': 2, a: {} }),
  put('kids', 'k1', { parent: 'ann', x: 1, 'a.b': 1, a: {} }),
  see(draft(), 'parents', 'ann', { name: 'ann', p: 1 }),
]);

// Field names that are not plain words are read in backticks: a formula field may sit under such a key, or under a
// parent named so, and is computed, renamed with what it reads and recomputed like any other, also when a linked row
// it reads changes.
chain('formulas: a formula field under a key with a space is computed, renamed and recomputed', [
  table('products', obj({ 'list price': num })),
  table(
    'lines',
    obj({
      product: link('products'),
      qty: num,
      'unit price': formula('product.`list price` * 2'),
      'line totals': obj({ 'net total': formula('@row.`unit price` * @row.qty') }),
    }),
  ),
  put('products', 'apple', { 'list price': 10 }),
  put('lines', 'first', { product: 'apple', qty: 4, 'line totals': {} }),
  see(draft(), 'lines', 'first', { product: 'apple', qty: 4, 'unit price': 20, 'line totals': { 'net total': 80 } }),
  migrate([{ op: 'move', table: 'lines', path: ['unit price'], to: ['price each'] }]),
  schema(
    draft(),
    'lines',
    obj({
      product: link('products'),
      qty: num,
      'line totals': obj({ 'net total': formula('@row.`price each` * @row.qty') }),
      'price each': formula('product.`list price` * 2'),
    }),
  ),
  put('products', 'apple', { 'list price': 5 }), // the dependant line is recomputed
  see(draft(), 'lines', 'first', { product: 'apple', qty: 4, 'line totals': { 'net total': 40 }, 'price each': 10 }),
]);
