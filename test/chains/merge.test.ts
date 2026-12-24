// Merges with literals (not modelled): the source's migration steps replayed on the target's rows, formulas recomputed
// by the merged schema, a definition step, and the merge base after earlier merges.
import { chain } from '../dsl/run.ts';
import {
  commit,
  def,
  deleteTable,
  draft,
  fork,
  head,
  merge,
  migrate,
  on,
  patchSchema,
  put,
  putMany,
  refused,
  remove,
  rename,
  renameTable,
  revert,
  rows,
  see,
  table,
  tables,
} from '../dsl/actions.ts';
import { arr, formula, num, obj, str, use } from '../dsl/schema.ts';

const xy = (x: number, y = 0) => ({ x, y });

chain('merge replays the source steps on the target rows, in order and once; a cast or a loss refuses first', [
  table('products', obj({ qty: num, price: str, note: str })),
  put('products', 'pen', { qty: 1, price: '1', note: '' }),
  commit(),
  fork('feature', head()),
  migrate([
    { op: 'cast', table: 'products', path: ['price'], to: 'number' },
    { op: 'add', table: 'products', path: ['brand'], schema: str, default: 'generic' },
    { op: 'remove', table: 'products', path: ['note'] },
  ]),
  commit(),
  migrate([
    { op: 'move', table: 'products', path: ['price'], to: ['cost'] },
    { op: 'move', table: 'products', path: ['qty'], to: ['units'] },
  ]),
  commit(),
  on(
    'feature',
    put('products', 'pen', { qty: 5, price: '1', note: '' }),
    put('products', 'ink', { qty: 2, price: 'abc', note: 'mine' }),
  ),
  refused('cast_failed', [{ table: 'products', id: 'ink' }], on('feature', merge(head()))),
  on('feature', put('products', 'ink', { qty: 2, price: '7', note: 'mine' })),
  refused('data_loss', [{ table: 'products', id: 'ink' }], on('feature', merge(head()))), // pen's note is the Head's
  on('feature', merge(head(), { allowLoss: true })),
  rows(draft('feature'), 'products', {
    pen: { units: 5, cost: 1, brand: 'generic' },
    ink: { units: 2, cost: 7, brand: 'generic' },
  }),
  on('feature', put('products', 'ink', { units: 2, cost: 7, brand: 'mine' }), commit()),
  migrate([{ op: 'add', table: 'products', path: ['tax'], schema: num, default: 1 }]),
  commit(),
  on('feature', merge(head()), merge(head())),
  rows(draft('feature'), 'products', {
    pen: { units: 5, cost: 1, brand: 'generic', tax: 1 },
    ink: { units: 2, cost: 7, brand: 'mine', tax: 1 },
  }),
  on('feature', commit(), patchSchema('products', [{ op: 'add', path: '/properties/brand/maxLength', value: 9 }])),
  on('feature', put('products', 'pad', { units: 1, cost: 1, brand: 'acme', tax: 1 }), commit()),
  migrate([{ op: 'add', table: 'products', path: ['origin'], schema: str, default: 'local' }]),
  commit(),
  refused('merge_conflict', [{ table: 'products' }], on('feature', merge(head()))),
  refused(
    'merge_conflict',
    ['pen', 'pad', 'ink'].map((id) => ({ table: 'products', id })),
    on('feature', merge(head(), { resolve: [{ table: 'products', take: 'theirs' }] })),
  ),
]);

chain(
  'merge after a formula moved and changed: target rows computed anew; a freeze of an expression it lacks refuses',
  [
    table('loans', obj({ name: str, term: num, rate: formula('10 / term') })),
    put('loans', 'mortgage', { name: 'home', term: 1 }),
    commit(),
    fork('feature', head()),
    patchSchema('loans', [
      { op: 'move', from: '/properties/rate', path: '/properties/yield' },
      { op: 'replace', path: '/required', value: ['name', 'term', 'yield'] },
      { op: 'replace', path: '/properties/yield/x-with/expression', value: '20 / term' },
    ]),
    commit(),
    on(
      'feature',
      put('loans', 'car-loan', { name: 'car', term: 2 }),
      put('loans', 'mortgage', { name: 'house', term: 2 }),
      merge(head()),
    ),
    rows(draft('feature'), 'loans', {
      mortgage: { name: 'house', term: 2, yield: 10 },
      'car-loan': { name: 'car', term: 2, yield: 10 },
    }),
    on('feature', commit(), put('loans', 'student-loan', { name: 'study', term: 4 })),
    patchSchema('loans', [{ op: 'replace', path: '/properties/yield/x-with/expression', value: '40 / term' }]),
    commit(),
    on('feature', merge(head())),
    see(draft('feature'), 'loans', 'student-loan', { name: 'study', term: 4, yield: 10 }),
    patchSchema('loans', [{ op: 'replace', path: '/properties/yield/x-with/expression', value: '80 / term' }]),
    commit(),
    patchSchema('loans', [{ op: 'replace', path: '/properties/yield', value: num }]),
    commit(),
    refused('unsupported', [{ table: 'loans', path: ['yield'] }], on('feature', merge(head()))),
  ],
);

chain('merge of a definition step: one step travels whole; its ops reach the uses the target added', [
  def('Money', obj({ amount: num })),
  table('orders', obj({ price: use('Money'), note: str })),
  put('orders', 'first-order', { price: { amount: 1 }, note: 'gift' }),
  commit(),
  fork('feature', head()),
  migrate([
    { op: 'move', definition: 'Money', path: ['amount'], to: ['value'] },
    { op: 'add', table: 'orders', path: ['qty'], schema: num, default: 3 },
  ]),
  commit(),
  on('feature', table('fees', obj({ fee: use('Money') })), put('fees', 'delivery', { fee: { amount: 5 } })),
  refused(
    'incomplete_selection',
    [{ table: 'orders' }],
    on('feature', merge(head(), { select: [{ table: 'project:Money' }] })),
  ),
  on('feature', merge(head())),
  see(draft('feature'), 'orders', 'first-order', { price: { value: 1 }, note: 'gift', qty: 3 }),
  see(draft('feature'), 'fees', 'delivery', { fee: { value: 5 } }),
]);

chain('merge base: a whole merge of a revision seen by both sides; a selective, reverted or Draft-source one is not', [
  table('points', obj({ x: num, y: num })),
  putMany('points', [
    { id: 'start', data: xy(0) },
    { id: 'end', data: xy(0) },
  ]),
  commit(),
  ...['feature', 'child', 'other', 'selective', 'reverted', 'partly-reverted', 'from-draft'].map((b) =>
    fork(b, head()),
  ),
  on(
    'feature',
    put('points', 'start', xy(1)),
    put('points', 'end', xy(1)),
    table('scratch', obj({ x: num })),
    put('scratch', 'late', { x: 1 }),
  ),
  on('feature', commit(), deleteTable('scratch'), commit()),
  merge(head('feature')),
  see(draft(), 'points', 'end', xy(1)),
  commit(),
  on('child', merge(head('feature'))),
  see(draft('child'), 'points', 'start', xy(1)),
  on('other', put('points', 'added', xy(4)), commit()),
  merge(head('other')),
  rows(draft(), 'points', { end: xy(1), start: xy(1), added: xy(4) }),
  on('selective', merge(head('feature'), { select: [{ table: 'points', id: 'start' }] }), commit()),
  on('reverted', merge(head('feature')), revert()),
  on('partly-reverted', merge(head('feature')), revert({ select: [{ table: 'points', id: 'end' }] }), commit()),
  on('feature', put('points', 'start', xy(0)), commit()),
  merge(head('feature')),
  see(draft(), 'points', 'start', xy(0)),
  ...['selective', 'reverted', 'partly-reverted'].map((b) => [
    on(b, put('points', 'late', xy(9)), commit(), merge(head('feature'))),
    see(draft(b), 'points', 'end', xy(1)),
  ]),
  on('feature', put('points', 'start', xy(2))),
  on('from-draft', merge(draft('feature')), commit()),
  on('feature', put('points', 'start', xy(3)), commit()),
  refused('merge_conflict', undefined, on('from-draft', merge(head('feature')))),
]);

// Refactoring 02: a union value moved to different arms on both sides is one conflict at the union, resolved whole.
const arm = (kind: string, size: string) => obj({ kind: { const: kind }, [size]: num });
const shape = obj({ outline: { oneOf: [arm('circle', 'radius'), arm('square', 'side'), arm('triangle', 'base')] } });
chain('merge: a union moved to different arms on both sides is one conflict at the union; resolved, it takes theirs', [
  table('shapes', shape),
  put('shapes', 'logo', { outline: { kind: 'circle', radius: 1 } }),
  commit(),
  fork('redesign', head()),
  put('shapes', 'logo', { outline: { kind: 'square', side: 2 } }),
  on('redesign', put('shapes', 'logo', { outline: { kind: 'triangle', base: 3 } }), commit()),
  refused('merge_conflict', [{ table: 'shapes', id: 'logo', path: ['outline'] }], merge(head('redesign'))),
  merge(head('redesign'), { resolve: [{ table: 'shapes', id: 'logo', path: ['outline'], take: 'theirs' }] }),
  see(draft(), 'shapes', 'logo', { outline: { kind: 'triangle', base: 3 } }),
]);

// Migration log (twin rows): a row only the target has goes through every merged step as its twin at the source did.
const lamp = (i: number) => ({
  title: `Lamp ${i}`,
  price: ['1.50', '2', '0'][i - 1],
  stock: i * 10,
  note: 'unpacked',
  tags: [{ name: 'new' }],
  size: { width: i },
});
const migratedLamp = (i: number) => ({
  name: `Lamp ${i}`,
  price: [1.5, 2, 0][i - 1],
  extra: 'none',
  tags: [{ name: 'new', rank: 7 }],
  size: { width: i, height: 2, stock: String(i * 10) },
});
const lamps = (prefix: string, data: (i: number) => object) =>
  [1, 2, 3].map((i) => ({ id: `${prefix}-${i}`, data: data(i) }));
chain('merge: rows only the target has go through every merged step as their twins at the source did', [
  table(
    'lamps',
    obj({ title: str, price: str, stock: num, note: str, tags: arr(obj({ name: str })), size: obj({ width: num }) }),
  ),
  putMany('lamps', lamps('lamp', lamp)),
  commit(),
  fork('outlet', head()),
  on('outlet', putMany('lamps', lamps('outlet-lamp', lamp)), commit()),
  migrate([
    { op: 'add', table: 'lamps', path: ['extra'], schema: str, default: 'none' },
    { op: 'add', table: 'lamps', path: ['size', 'height'], schema: num, default: 2 },
    { op: 'add', table: 'lamps', path: ['tags', '*', 'rank'], schema: num, default: 7 },
    { op: 'remove', table: 'lamps', path: ['note'] },
    { op: 'move', table: 'lamps', path: ['title'], to: ['name'] },
    { op: 'move', table: 'lamps', path: ['stock'], to: ['size', 'stock'] },
    { op: 'cast', table: 'lamps', path: ['price'], to: 'number' },
  ]),
  patchSchema('lamps', [{ op: 'replace', path: '/properties/size/properties/stock/type', value: 'string' }]),
  commit(),
  on('outlet', merge(head('main')), commit()),
  rows(
    draft('outlet'),
    'lamps',
    Object.fromEntries(
      [...lamps('lamp', migratedLamp), ...lamps('outlet-lamp', migratedLamp)].map((r) => [r.id, r.data]),
    ),
  ),
]);

// Regression and feature tests (counted apart): reused ids, to the end of the file.
// A merge whose source freed an id and reused it (a removal, a rename away, a swap, a chain) merges.
const text = (ids: string[]) => ids.map((id) => ({ id, data: { text: id } }));
chain('merge: a merge brings ids and names the source freed and reused: removal, rename chain, swap, table', [
  table('cards', obj({ text: str })),
  table('decks', obj({ text: str })),
  table('shelves', obj({ text: str })),
  putMany('cards', text(['old', 'kept', 'x', 'y', 'left', 'right', 'gone'])),
  put('decks', 'ace', { text: 'ace' }),
  put('shelves', 'top', { text: 'top' }),
  commit(),
  fork('feature', head()),
  on(
    'feature',
    remove('cards', 'old'),
    rename('cards', 'kept', 'old'),
    rename('cards', 'x', 'z'),
    rename('cards', 'y', 'x'),
    rename('cards', 'left', 'swap'),
    rename('cards', 'right', 'left'),
    rename('cards', 'swap', 'right'),
    remove('cards', 'gone'),
    put('cards', 'gone', { text: 'new gone' }),
    deleteTable('decks'),
    renameTable('shelves', 'decks'),
    commit(),
  ),
  merge(head('feature')),
  rows(draft(), 'cards', {
    old: { text: 'kept' },
    z: { text: 'x' },
    x: { text: 'y' },
    left: { text: 'right' },
    right: { text: 'left' },
    gone: { text: 'new gone' },
  }),
  tables(draft(), ['cards', 'decks']),
  rows(draft(), 'decks', { top: { text: 'top' } }),
]);

// Coverage gaps: two renames of one row; a selection leaving out a table or a link target.
import { link } from '../dsl/schema.ts';
chain('merge: both sides renamed one row otherwise, a conflict on the row; theirs takes the source id', [
  table('authors', obj({ name: str })),
  put('authors', 'tolstoy', { name: 'Tolstoy' }),
  commit(),
  fork('feature', head()),
  on('feature', rename('authors', 'tolstoy', 'leo-tolstoy'), commit()),
  rename('authors', 'tolstoy', 'lev-tolstoy'),
  refused('merge_conflict', [{ table: 'authors', id: 'lev-tolstoy' }], merge(head('feature'))),
  merge(head('feature'), { resolve: [{ table: 'authors', id: 'lev-tolstoy', take: 'theirs' }] }),
  rows(draft(), 'authors', { 'leo-tolstoy': { name: 'Tolstoy' } }),
]);

chain('merge with a selection: a row of a table the selection leaves out, a row whose link target it leaves out', [
  table('authors', obj({ name: str })),
  table('books', obj({ title: str, author: link('authors') })),
  commit(),
  fork('feature', head()),
  on(
    'feature',
    table('reviews', obj({ text: str })),
    put('reviews', 'praise', { text: 'Long, good' }),
    put('authors', 'tolstoy', { name: 'Tolstoy' }),
    put('books', 'war-and-peace', { title: 'War and Peace', author: 'tolstoy' }),
    commit(),
  ),
  refused(
    'incomplete_selection',
    [{ table: 'reviews' }],
    merge(head('feature'), { select: [{ table: 'reviews', id: 'praise' }] }),
  ),
  refused(
    'incomplete_selection',
    [{ table: 'authors', id: 'tolstoy' }],
    merge(head('feature'), { select: [{ table: 'books', id: 'war-and-peace' }] }),
  ),
  merge(head('feature'), {
    select: [
      { table: 'books', id: 'war-and-peace' },
      { table: 'authors', id: 'tolstoy' },
    ],
  }),
  tables(draft(), ['authors', 'books']),
]);

chain('merge: the source deleted a table where the target added or changed rows, a conflict on the table', [
  table('notes', obj({ text: str })),
  put('notes', 'kept', { text: 'kept' }),
  commit(),
  fork('cleanup', head()),
  on('cleanup', deleteTable('notes'), commit()),
  put('notes', 'added', { text: 'added' }),
  refused('merge_conflict', [{ table: 'notes' }], merge(head('cleanup'))),
  revert(),
  put('notes', 'kept', { text: 'changed' }),
  refused('merge_conflict', [{ table: 'notes' }], merge(head('cleanup'))),
  merge(head('cleanup'), { resolve: [{ table: 'notes', take: 'theirs' }] }),
  tables(draft(), []),
]);

chain('merge: rows added on both sides with one id, equal data, are not a conflict; unequal data is', [
  table('tools', obj({ name: str })),
  commit(),
  fork('shop', head()),
  on('shop', put('tools', 'saw', { name: 'Saw' }), put('tools', 'axe', { name: 'Axe' }), commit()),
  put('tools', 'saw', { name: 'Saw' }),
  put('tools', 'axe', { name: 'Hatchet' }),
  refused('merge_conflict', [{ table: 'tools', id: 'axe' }], merge(head('shop'))),
  put('tools', 'axe', { name: 'Axe' }),
  merge(head('shop')),
  rows(draft(), 'tools', { saw: { name: 'Saw' }, axe: { name: 'Axe' } }),
]);

// A merged row that links a row the target removed meanwhile: dangling_ref, and nothing is merged.
chain('merge: a source row linking a row the target removed is dangling_ref', [
  table('authors', obj({ name: str })),
  table('books', obj({ author: link('authors') })),
  put('authors', 'tolstoy', { name: 'Leo' }),
  commit(),
  fork('feature', head()),
  on('feature', put('books', 'war', { author: 'tolstoy' }), commit()),
  remove('authors', 'tolstoy'),
  commit(),
  refused('dangling_ref', [{ table: 'authors', id: 'tolstoy' }], merge(head('feature'))),
]);

// A changed definition reaches a place where only the target uses it (here through a definition the target changed);
// when the source also changed that table (its schema taken by a resolve), the merge is unsupported.
chain('merge of a definition step: unsupported when the source also changed a table the target uses it in alone', [
  def('Money', obj({ amount: num })),
  def('Box', obj({ size: num })),
  table('fees', obj({ fee: use('Money') })),
  table('orders', obj({ box: use('Box'), note: str })),
  commit(),
  fork('feature', head()),
  migrate([{ op: 'move', definition: 'Money', path: ['amount'], to: ['value'] }]),
  commit(),
  migrate([{ op: 'add', table: 'orders', path: ['qty'], schema: num, default: 3 }]),
  commit(),
  on(
    'feature',
    migrate([{ op: 'add', definition: 'Box', path: ['price'], schema: use('Money'), default: { amount: 0 } }]),
    commit(),
  ),
  refused('merge_conflict', [{ table: 'orders' }], on('feature', merge(head()))),
  refused(
    'unsupported',
    [{ table: 'orders' }],
    on('feature', merge(head(), { resolve: [{ table: 'orders', take: 'theirs' }] })),
  ),
]);
