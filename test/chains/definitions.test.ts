// Definitions: shared (`project:`) and local (`$defs`), parameters (`x-with`), recursion, the bundle, built-ins, and
// what a partial commit needs to keep every reference resolvable.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { s } from '../../src/schema/index.ts';
import { chain, session } from '../dsl/run.ts';
import {
  bundle,
  commit,
  def,
  defs,
  deleteDef,
  diff,
  draft,
  head,
  migrate,
  patchDef,
  patchSchema,
  put,
  refused,
  remove,
  result,
  rev,
  revert,
  rows,
  see,
  setDef,
  setSchema,
  table,
  blankFile,
} from '../dsl/actions.ts';
import { arr, fieldRef, int, link, local, num, obj, readBack, str, tableRef, use, withSlots } from '../dsl/schema.ts';

const ann = (country?: string) => ({
  name: 'Ann',
  home: { street: 'A 1', town: 'Oslo', ...(country !== undefined && { country }) },
  past: [{ street: 'B 2', town: 'Rome', ...(country !== undefined && { country: '' }) }],
});
chain('definition by path: every use follows, array items included; saves take their options in both forms', [
  def('Address', obj({ street: str, city: str })),
  table('customers', obj({ name: str, home: use('Address'), past: arr(use('Address')) })),
  put('customers', 'ann', {
    name: 'Ann',
    home: { street: 'A 1', city: 'Oslo' },
    past: [{ street: 'B 2', city: 'Rome' }],
  }),
  commit({ label: 'before-rename' }),
  setDef('Address', obj({ street: str, city: str, country: str })),
  patchDef('Address', [{ op: 'move', from: '/properties/city', path: '/properties/town' }]),
  see(draft(), 'customers', 'ann', ann('')),
  see(rev('before-rename'), 'customers', 'ann', {
    name: 'Ann',
    home: { street: 'A 1', city: 'Oslo' },
    past: [{ street: 'B 2', city: 'Rome' }],
  }),
  refused('in_use', [{ table: 'customers' }], deleteDef('Address')),
  commit(),
  put('customers', 'ann', ann('NO')),
  setDef('Address', obj({ street: str, town: str }), { dry: true }),
  result({ ops: [{ op: 'remove', definition: 'Address', path: ['country'] }], changed: [1], failing: [], loss: [1] }),
  refused('data_loss', [{ table: 'customers', id: 'ann' }], setDef('Address', obj({ street: str, town: str }))),
  setDef('Address', obj({ street: str, town: str }), { allowLoss: true }),
  see(draft(), 'customers', 'ann', ann()),
  revert(),
  put('customers', 'ann', ann('NO')),
  setDef('Address', { schema: obj({ street: str, town: str }) }, { allowLoss: true }),
  defs(draft(), { Address: obj({ street: str, town: str }) }),
  see(draft(), 'customers', 'ann', ann()),
]);

const grid = (...v: string[]) => ({ rows: [{ cells: v.map((x) => ({ value: x })) }, { cells: [] }] });
const toNumber = { op: 'cast', definition: 'Grid', path: ['rows', '*', 'cells', '*', 'value'], to: 'number' };
chain('a cast inside nested arrays of a shared definition that fails at one use changes no use site', [
  def('Grid', obj({ rows: arr(obj({ cells: arr(obj({ value: str })) })) })),
  table('sheets', obj({ grid: use('Grid') })),
  table('workbooks', obj({ grids: arr(use('Grid')) })),
  put('sheets', 'budget', { grid: grid('1') }),
  put('workbooks', 'reports', { grids: [grid('2', 'none')] }),
  commit(),
  refused('cast_failed', [{ table: 'workbooks', id: 'reports' }], migrate([toNumber])),
  diff(head(), draft(), []),
  put('workbooks', 'reports', { grids: [grid('2', '3')] }),
  migrate([toNumber]),
  see(draft(), 'sheets', 'budget', { grid: { rows: [{ cells: [{ value: 1 }] }, { cells: [] }] } }),
  see(draft(), 'workbooks', 'reports', { grids: [{ rows: [{ cells: [{ value: 2 }, { value: 3 }] }, { cells: [] }] }] }),
]);

chain(
  'scopes: a local entry and a project definition of one name; a ref inside a definition resolves in its own $defs',
  [
    def('Money', obj({ amount: num })),
    table('prices', { ...obj({ local: local('Money'), shared: use('Money') }), $defs: { Money: int } }),
    put('prices', 'first', { local: 1, shared: { amount: 2 } }),
    refused('invalid_data', undefined, put('prices', 'first', { local: 'not-a-number', shared: { amount: 2 } })),
    refused('invalid_data', undefined, put('prices', 'first', { local: 1, shared: 3 })),
    ...['other:Money', 'project:Nope', 'builtin:Nope', '#/$defs/Nope', 'Money'].map(($ref) =>
      refused('dangling_ref', undefined, table('broken', obj({ price: { $ref } }))),
    ),
    def('Address', { ...obj({ street: str, geo: local('Geo') }), $defs: { Geo: obj({ lat: num }) } }),
    table('customers', { ...obj({ home: use('Address'), geo: local('Geo') }), $defs: { Geo: obj({ name: str }) } }),
    put('customers', 'first', { home: { street: 'Main St', geo: { lat: 1 } }, geo: { name: 'Oslo' } }),
    refused(
      'invalid_data',
      undefined,
      put('customers', 'first', { home: { street: 'Main St', geo: { name: 'Oslo' } }, geo: { name: 'Oslo' } }),
    ),
  ],
);

const node = obj({ label: str, kids: arr(local('Node')) });
const tree = (depth: number, leaf: unknown = 'leaf', key = 'label'): any => ({
  [key]: depth ? 'n' : leaf,
  kids: depth ? [tree(depth - 1, leaf, key)] : [],
});
chain(
  'recursion: a local tree validates deep; recursion in a definition, a catalog cycle, a plugin keyword in it refused',
  [
    table('trees', { ...obj({ root: local('Node') }), $defs: { Node: node } }),
    put('trees', 'five-deep', { root: tree(5) }),
    refused('invalid_data', undefined, put('trees', 'number-leaf', { root: tree(5, 7) })),
    refused('unsupported', undefined, def('Tree', { ...obj({ root: local('Node') }), $defs: { Node: node } })),
    def('Parent', obj({ size: num })),
    def('Child', obj({ parent: use('Parent') })),
    refused('invalid_data', undefined, setDef('Parent', obj({ child: use('Child') }))),
    table('products', obj({ title: str })),
    refused(
      'unsupported',
      undefined,
      table('menus', {
        ...obj({ root: local('Item') }),
        $defs: { Item: obj({ product: link('products'), kids: arr(local('Item')) }) },
      }),
    ),
    // the same keyword reached through a shared definition used inside the recursion
    def('Pick', obj({ product: link('products') })),
    table('picks', obj({ pick: use('Pick') })),
    refused(
      'unsupported',
      undefined,
      table('menus', {
        ...obj({ root: local('Item') }),
        $defs: { Item: obj({ pick: use('Pick'), kids: arr(local('Item')) }) },
      }),
    ),
    def('Note', obj({ text: str })),
    table('notes', {
      ...obj({ root: local('Item') }),
      $defs: { Item: obj({ note: use('Note'), kids: arr(local('Item')) }) },
    }),
    refused('unsupported', undefined, setDef('Note', obj({ text: str, product: link('products') }))),
  ],
);

// Regression: an op inside a recursive local definition reached its first level only (preview:
// `move root.label -> root.name`); it now repeats at every depth (definitions.ts `places`, store/transform.ts).
chain('recursion: a field inside a recursive local node is renamed at every depth', [
  table('trees', { ...obj({ root: local('Node') }), $defs: { Node: node } }),
  put('trees', 'three-deep', { root: tree(3) }),
  commit(),
  patchSchema('trees', [{ op: 'move', from: '/$defs/Node/properties/label', path: '/$defs/Node/properties/name' }]),
  see(draft(), 'trees', 'three-deep', { root: tree(3, 'leaf', 'name') }),
]);

const cur = (...codes: string[]) => ({ currency: { type: 'string', enum: codes } });
const money = withSlots(obj({ amount: num, currency: { type: 'string', default: '', 'x-param': 'currency' } }));
const priced = (currency: string, amount = 1) => ({ amount, currency });
chain('x-with: uses of one definition with different arguments; bad arguments; narrowing keeps the field', [
  def('Money', money),
  table('prices', obj({ eur: use('Money', cur('EUR', 'CHF')), usd: use('Money', cur('USD')) })),
  put('prices', 'pen', { eur: priced('EUR'), usd: priced('USD') }),
  refused('invalid_data', undefined, put('prices', 'refused-row', { eur: priced('USD'), usd: priced('USD') })),
  refused('invalid_data', undefined, put('prices', 'refused-row', { eur: priced('EUR'), usd: priced('EUR') })),
  refused('invalid_data', undefined, table('broken', obj({ price: use('Money', { nope: str }) }))),
  refused('invalid_data', undefined, table('broken', obj({ price: use('Money', { currency: obj({ code: str }) }) }))),
  table('presets', obj({ table: tableRef(), sort: fieldRef('table') })),
  put('presets', 'by-currency', { table: 'prices', sort: 'eur.currency' }),
  commit(),
  refused(
    'invalid_data',
    [{ table: 'prices', id: 'pen' }],
    setSchema('prices', obj({ eur: use('Money', cur('CHF')), usd: use('Money', cur('USD')) })),
  ),
  setSchema('prices', obj({ eur: use('Money', cur('EUR')), usd: use('Money', cur('USD')) })),
  see(draft(), 'presets', 'by-currency', { table: 'prices', sort: 'eur.currency' }),
  see(draft(), 'prices', 'pen', { eur: priced('EUR'), usd: priced('USD') }),
]);

const item = (n: number) => ({
  eur: priced('EUR', n),
  usd: priced('USD', n),
  localEur: priced('EUR', n),
  localUsd: priced('USD', n),
  cover: { fileId: `f${n}` },
  at: { street: 's', geo: { lat: n } },
  lines: [{ qty: n }],
});
chain(
  'bundle: a plain validator with it decides as the engine (bound catalog and local uses, a built-in, nested refs)',
  [
    def('Money', money),
    def('Address', { ...obj({ street: str, geo: local('Geo') }), $defs: { Geo: obj({ lat: num }) } }),
    table('items', {
      ...obj({
        eur: use('Money', cur('EUR')),
        usd: use('Money', cur('USD')),
        localEur: { ...local('Money'), 'x-with': cur('EUR') },
        localUsd: { ...local('Money'), 'x-with': cur('USD') },
        cover: { $ref: 'builtin:File' },
        at: use('Address'),
        lines: arr(local('Line')),
      }),
      $defs: { Money: money, Line: obj({ qty: int }) },
    }),
    put('items', 'first', item(1)),
    bundle(
      draft(),
      'items',
      [
        { eur: priced('GBP') },
        { localEur: priced('USD') },
        { localUsd: priced('EUR') },
        { usd: { amount: 'not-a-number', currency: 'USD' } },
        { at: { street: 's', geo: { lat: 'not-a-number' } } },
        { lines: [{ qty: 1.5 }] },
        {},
      ].map((x) => ({
        ...item(1),
        cover: { fileId: 'f1', status: 'pending', url: '', ...blankFile },
        ...x,
      })),
      [false, false, false, false, false, false, true],
    ),
  ],
);

chain('built-ins: in the first revision of a project, read-only for a client', [
  diff(head(), draft(), []),
  refused('unsupported', undefined, migrate([{ op: 'remove', definition: 'builtin:File', path: ['url'] }])),
  refused('unsupported', undefined, table('builtin:files', obj({ name: str }))),
]);

const line = (product: string) => ({ product, qty: 1 });
chain('local definitions: a link inside one used twice is checked at both uses; ops inside one reach both uses', [
  table('products', obj({ title: str })),
  put('products', 'pen', { title: 'one' }),
  table('orders', {
    ...obj({ lines: arr(local('Line')), extra: local('Line') }),
    $defs: { Line: obj({ product: link('products'), qty: num }) },
  }),
  refused(
    'dangling_ref',
    undefined,
    put('orders', 'refused-order', { lines: [line('missing-product')], extra: line('pen') }),
  ),
  refused('dangling_ref', undefined, put('orders', 'refused-order', { lines: [], extra: line('missing-product') })),
  put('orders', 'order', { lines: [line('pen'), line('pen')], extra: line('pen') }),
  refused('in_use', undefined, remove('products', 'pen')),
  commit(),
  patchSchema('orders', [
    { op: 'move', from: '/$defs/Line/properties/qty', path: '/$defs/Line/properties/count' },
    { op: 'replace', path: '/$defs/Line/properties/count/type', value: 'string' },
    { op: 'add', path: '/$defs/Line/properties/note', value: { type: 'string', default: 'none' } },
    { op: 'add', path: '/$defs/Line/required/-', value: 'note' },
  ]),
  rows(draft(), 'orders', {
    order: {
      lines: [
        { product: 'pen', count: '1', note: 'none' },
        { product: 'pen', count: '1', note: 'none' },
      ],
      extra: { product: 'pen', count: '1', note: 'none' },
    },
  }),
]);

chain(
  'partial commit and revert keep every reference resolvable; "?" in a $defs name and a repeated x-id are refused',
  [
    def('Unit', obj({ value: num })),
    def('Measure', obj({ unit: use('Unit') })),
    refused('incomplete_selection', [{ table: 'project:Unit' }], commit({ select: [{ table: 'project:Measure' }] })),
    def('Weight', obj({ grams: num })),
    table('parcels', obj({ weight: use('Weight') })),
    commit(),
    setSchema('parcels', obj({ count: { ...num, default: 0 } })),
    deleteDef('Weight'),
    refused('incomplete_selection', [{ table: 'project:Weight' }], commit({ select: [{ table: 'project:Weight' }] })),
    commit({ select: [{ table: 'project:Weight' }, { table: 'parcels' }] }),
    def('Color', obj({ hue: num })),
    table('paints', obj({ color: use('Color') })),
    refused('incomplete_selection', [{ table: 'project:Color' }], revert({ select: [{ table: 'project:Color' }] })),
    refused(
      'invalid_data',
      undefined,
      table('dup', obj({ first: { ...str, 'x-id': 'same' }, second: { ...str, 'x-id': 'same' } })),
    ),
    refused(
      'invalid_data',
      undefined,
      table('odd-names', { ...obj({ first: local('M?value') }), $defs: { 'M?value': num } }),
    ),
  ],
);

// Regression and feature tests (counted apart): setDefinition and createDefinition, to the end of the file.
const crate = (width: unknown, more: object = {}) => ({
  size: { width, unit: 'cm', ...more },
  sizes: [{ width: 'n/a', unit: 'm', ...more }],
});
chain(
  'setDefinition: an id-free definition keeps the values at every use; a type change is a cast; a rename is remove + add',
  [
    def('Size', obj({ width: str, unit: str })),
    table('crates', obj({ size: use('Size'), sizes: arr(use('Size')) })),
    put('crates', 'c1', crate('2')),
    commit(),
    setDef('Size', obj({ width: str, unit: str }), { dry: true }),
    result({ ops: [], changed: [], failing: [], loss: [] }),
    refused('cast_failed', [{ table: 'crates', id: 'c1' }], setDef('Size', obj({ width: num, unit: str }))),
    setDef('Size', obj({ width: num, unit: str }), { cast: 'lenient' }),
    setDef('Size', obj({ width: num, unit: str, depth: num })),
    see(draft(), 'crates', 'c1', {
      size: { width: 2, unit: 'cm', depth: 0 },
      sizes: [{ width: 0, unit: 'm', depth: 0 }],
    }),
    commit(),
    setDef('Size', obj({ width: num, measure: str, depth: num }), { dry: true }),
    result({
      ops: [
        { op: 'remove', definition: 'Size', path: ['unit'] },
        { op: 'add', definition: 'Size', path: ['measure'], schema: str, default: '' },
      ],
      changed: [1, 1],
      failing: [],
      loss: [0, 0],
    }),
    setDef('Size', readBack({ unit: 'measure' })),
    setDef('Size', readBack({}, { label: str })),
    see(draft(), 'crates', 'c1', {
      size: { width: 2, measure: 'cm', depth: 0, label: '' },
      sizes: [{ width: 0, measure: 'm', depth: 0, label: '' }],
    }),
  ],
);

// createDefinition takes a definition as one object, `{ name, schema }` or a builder `s.def(...)` (API.md, GUIDE).
const draftOfMain = { branch: 'main', at: 'draft' } as const;
const createdFromOneObject = {
  'as { name, schema }': { name: 'Money', schema: obj({ amount: num, currency: str }) },
  'as a builder s.def(...)': s.def('Money', { amount: s.number(), currency: s.string() }),
};
for (const [how, definition] of Object.entries(createdFromOneObject))
  void test(`createDefinition ${how} creates the definition, readable by its name`, async () => {
    const { side } = await session();
    await side.p.createDefinition('main', definition);
    const read = await side.p.definition(draftOfMain, 'Money');
    const { properties } = read.schema as { properties: Record<string, { type: string }> };
    const fieldTypes = Object.entries(properties).map(([field, { type }]) => [field, type]);
    assert.deepEqual(
      [read.name, fieldTypes],
      [
        'Money',
        [
          ['amount', 'number'],
          ['currency', 'string'],
        ],
      ],
    );
  });
