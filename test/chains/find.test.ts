// Regression and feature tests (counted apart): find, the whole file.
// find: every value of a definition in every table at a point, by table, row id and path, paged across tables; `where`
// on the value, `tables` narrows, an old revision reads as it was; admission as search (`scanLimit` lowered to 6).
import { chain } from '../dsl/run.ts';
import { blankFile, commit, def, draft, find, put, refused, remove, rev, table, upload } from '../dsl/actions.ts';
import { arr, link, local, num, obj, str, use } from '../dsl/schema.ts';

const file = { $ref: 'builtin:File' };
const pending = (fileId: string) => ({ fileId, status: 'pending', url: '', ...blankFile });
const pendingOnly = { data: { path: 'status', equals: 'pending' } };
const uploaded = (fileId: string) => ({ ...pending(fileId), status: 'uploaded', url: `/files/${fileId}` });

chain('find builtin:File: a field, array items, a nested object; pages across tables; where; tables; an old revision', [
  table('albums', obj({ title: str, cover: file })),
  table('posts', obj({ title: str, gallery: arr(file) })),
  table('shops', obj({ name: str, brand: obj({ logo: file, motto: str }) })),
  table('notes', obj({ text: str })),
  put('notes', 'n1', { text: 'no files here' }),
  put('albums', 'a1', { title: 'Spring', cover: { fileId: 'spring' } }),
  put('posts', 'p1', { title: 'Beach', gallery: [{ fileId: 'sand' }, { fileId: 'sea' }] }),
  put('posts', 'p2', { title: 'Empty', gallery: [] }),
  put('shops', 's1', { name: 'Oak', brand: { logo: { fileId: 'oak-logo' }, motto: 'wood' } }),
  upload('albums', 'a1', 'spring'),
  find(draft(), 'builtin:File', {}, [
    { at: 'albums/a1/cover', value: { ...uploaded('spring'), hash: 'sha1:spring' } },
    { at: 'posts/p1/gallery.0', value: pending('sand') },
    { at: 'posts/p1/gallery.1', value: pending('sea') },
    { at: 'shops/s1/brand.logo', value: pending('oak-logo') },
  ]),
  find(draft(), 'builtin:File', { limit: 2 }, [
    ['albums/a1/cover', 'posts/p1/gallery.0'],
    ['posts/p1/gallery.1', 'shops/s1/brand.logo'],
  ]),
  find(draft(), 'builtin:File', { limit: 1, where: pendingOnly }, [
    ['posts/p1/gallery.0'],
    ['posts/p1/gallery.1'],
    ['shops/s1/brand.logo'],
  ]),
  find(draft(), 'builtin:File', { where: { data: { path: 'fileId', string_starts_with: 's' } }, limit: 9 }, [
    ['albums/a1/cover', 'posts/p1/gallery.0', 'posts/p1/gallery.1'],
  ]),
  find(draft(), 'builtin:File', { tables: ['shops', 'notes'] }, [
    { at: 'shops/s1/brand.logo', value: pending('oak-logo') },
  ]),
  find(draft(), 'builtin:File', { tables: ['notes'] }, []),
  refused('not_found', undefined, find(draft(), 'builtin:File', { tables: ['shops', 'nowhere'] })),
  refused('not_found', undefined, find(draft(), 'builtin:Nope')),
  refused('not_found', undefined, find(draft(), 'Nope')),
  upload('posts', 'p1', 'sand'),
  upload('posts', 'p1', 'sea'),
  upload('shops', 's1', 'oak-logo'),
  commit({ label: 'r1' }),
  remove('posts', 'p1'),
  put('posts', 'p2', { title: 'Full', gallery: [{ fileId: 'sky' }] }),
  find(draft(), 'builtin:File', { limit: 9 }, [['albums/a1/cover', 'posts/p2/gallery.0', 'shops/s1/brand.logo']]),
  find(rev('r1'), 'builtin:File', { limit: 9 }, [
    ['albums/a1/cover', 'posts/p1/gallery.0', 'posts/p1/gallery.1', 'shops/s1/brand.logo'],
  ]),
  find(draft(), 'builtin:File', { where: pendingOnly, limit: 9 }, [['posts/p2/gallery.0']]),
  find(rev('r1'), 'builtin:File', { where: pendingOnly }, []),
]);

const money = (amount: number) => ({ amount, currency: 'EUR' });
const eur = { data: { path: 'currency', equals: 'EUR' } };
chain(
  'find project:Money: through another definition (links by id), in array items and a recursive tree; a ref with no uses',
  [
    table('currencies', obj({ name: str })),
    put('currencies', 'EUR', { name: 'Euro' }),
    def('Money', obj({ amount: num, currency: str })),
    def('Price', obj({ net: use('Money'), gross: use('Money'), in: link('currencies') })),
    def('Unused', obj({ text: str })),
    table('orders', obj({ total: use('Money'), lines: arr(obj({ price: use('Price') })) })),
    table('plans', {
      ...obj({ root: local('Step') }),
      $defs: { Step: obj({ cost: use('Money'), next: arr(local('Step')) }) },
    }),
    put('orders', 'o1', { total: money(30), lines: [{ price: { net: money(10), gross: money(12), in: 'EUR' } }] }),
    put('plans', 'x', { root: { cost: money(1), next: [{ cost: money(2), next: [{ cost: money(3), next: [] }] }] } }),
    find(draft(), 'project:Money', {}, [
      { at: 'orders/o1/lines.0.price.gross', value: money(12) },
      { at: 'orders/o1/lines.0.price.net', value: money(10) },
      { at: 'orders/o1/total', value: money(30) },
      { at: 'plans/x/root.cost', value: money(1) },
      { at: 'plans/x/root.next.0.cost', value: money(2) },
      { at: 'plans/x/root.next.0.next.0.cost', value: money(3) },
    ]),
    find(draft(), 'Money', { where: { AND: [{ data: { path: 'amount', gte: 10 } }, eur] }, limit: 9 }, [
      ['orders/o1/lines.0.price.gross', 'orders/o1/lines.0.price.net', 'orders/o1/total'],
    ]),
    find(draft(), 'Price', { where: { data: { path: 'in', equals: 'EUR' } } }, [
      { at: 'orders/o1/lines.0.price', value: { net: money(10), gross: money(12), in: 'EUR' } },
    ]),
    find(draft(), 'Unused', {}, []),
  ],
);

chain(
  'find admission: the using tables are read whole up to scanLimit versions together; else scan_refused naming them',
  [
    table('big', obj({ cover: file })),
    table('small', obj({ cover: file })),
    table('plain', obj({ text: str })),
    ...['1', '2', '3', '4', '5'].map((id) => put('big', id, { cover: { fileId: id } })),
    ...['1', '2', '3', '4', '5', '6', '7'].map((id) => put('plain', id, { text: id })),
    put('small', 's', { cover: { fileId: 's' } }),
    find(draft(), 'builtin:File', { limit: 9 }, [
      ['big/1/cover', 'big/2/cover', 'big/3/cover', 'big/4/cover', 'big/5/cover', 'small/s/cover'],
    ]),
    put('small', 't', { cover: { fileId: 't' } }),
    refused('scan_refused', [{ table: 'big' }, { table: 'small' }], find(draft(), 'builtin:File')),
    find(draft(), 'builtin:File', { tables: ['small'], limit: 9 }, [['small/s/cover', 'small/t/cover']]),
  ],
  { scanLimit: 6 },
);
