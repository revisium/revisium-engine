// Regression and feature tests (counted apart): document versions, the whole file.
// Versions on schemas: every table and definition document read with its version; a save, rename or delete with
// `expect` is refused (conflict) when the document changed since that read; a copy and an upload check the row's version.
// Definitions by bare name; a read fed back to its save; `definitions()` seeds a new project.
import { chain } from '../dsl/run.ts';
import {
  commit,
  copy,
  def,
  defVersion,
  defs,
  deleteDef,
  deleteTable,
  draft,
  head,
  patchDef,
  patchSchema,
  put,
  refused,
  renameTable,
  result,
  schema,
  schemaVersion,
  see,
  seedFrom,
  setDef,
  setSchema,
  table,
  upload,
  blankFile,
} from '../dsl/actions.ts';
import { asRead, num, obj, str, use } from '../dsl/schema.ts';

const file = { $ref: 'builtin:File' };
const pending = (fileId: string) => ({ fileId, status: 'pending', url: '', ...blankFile });
const uploaded = (fileId: string) => ({
  ...pending(fileId),
  status: 'uploaded',
  url: `/files/${fileId}`,
  hash: `sha1:${fileId}`,
});

// Two editors read one table document; the first saves; the second's save, made from the older
// read, would drop the field the first added: it is refused and nothing is removed.
chain('two editors of one table document: the save from the older read is conflict and no field is removed', [
  table('books', obj({ title: str })),
  put('books', 'dune', { title: 'Dune' }),
  commit(),
  schemaVersion('books', 'first-read'),
  setSchema('books', obj({ title: str, pages: num }), { expect: 'first-read' }),
  refused(
    'conflict',
    [{ table: 'books' }],
    setSchema('books', obj({ title: str, genre: str }), { expect: 'first-read' }),
  ),
  refused(
    'conflict',
    [{ table: 'books' }],
    patchSchema('books', [{ op: 'remove', path: '/properties/pages' }], { expect: 'first-read' }),
  ),
  schema(draft(), 'books', obj({ title: str, pages: num })),
  see(draft(), 'books', 'dune', { title: 'Dune', pages: 0 }),
  schemaVersion('books', 'second-read'),
  setSchema('books', obj({ title: str, pages: num, genre: str }), { expect: 'second-read' }),
  see(draft(), 'books', 'dune', { title: 'Dune', pages: 0, genre: '' }),
]);

chain(
  'versions: renameTable and deleteTable check the version; a read fed back derives nothing, a definition leaves it',
  [
    def('Money', obj({ amount: num })),
    table('prices', obj({ price: use('Money') })),
    table('notes', obj({ text: str })),
    commit(),
    schemaVersion('notes', 'notes-read'),
    schemaVersion('prices', 'prices-read'),
    setSchema('notes', obj({ text: str, author: str })),
    refused('conflict', [{ table: 'notes' }], renameTable('notes', 'memos', { expect: 'notes-read' })),
    refused('conflict', [{ table: 'notes' }], deleteTable('notes', { expect: 'notes-read' })),
    schemaVersion('notes', 'notes-reread'),
    renameTable('notes', 'memos', { expect: 'notes-reread' }),
    deleteTable('memos', { expect: 'notes-reread' }), // a rename keeps the version
    refused('not_found', undefined, setSchema('project:Money', obj({ amount: num }))),
    refused('not_found', undefined, schemaVersion('project:Money', 'not-a-table')),
    setSchema('prices', asRead(), { dry: true }),
    result({ ops: [], changed: [], failing: [], loss: [] }),
    setDef('Money', obj({ amount: num, currency: str })),
    renameTable('prices', 'costs', { expect: 'prices-read' }), // a definition it uses changed, its own document did not
  ],
);

// Definitions by bare name, each document with its version.
const moveCityToTown = [{ op: 'move', from: '/properties/city', path: '/properties/town' }];
chain('two editors of one definition: the save from the older read is conflict; patchDef, deleteDef; a seed', [
  def('Address', obj({ street: str })),
  def('Unused', obj({ note: str })),
  table('customers', obj({ home: use('Address') })),
  put('customers', 'ann', { home: { street: 'Main' } }),
  commit(),
  defVersion('Address', 'first-read'),
  defVersion('Unused', 'unused-read'),
  setDef('Address', obj({ street: str, city: str }), { expect: 'first-read' }),
  refused(
    'conflict',
    [{ table: 'project:Address' }],
    setDef('Address', obj({ street: str, zip: str }), { expect: 'first-read' }),
  ),
  refused('conflict', [{ table: 'project:Address' }], patchDef('Address', moveCityToTown, { expect: 'first-read' })),
  defs(draft(), { Address: obj({ street: str, city: str }), Unused: obj({ note: str }) }),
  see(draft(), 'customers', 'ann', { home: { street: 'Main', city: '' } }),
  refused('not_found', undefined, patchSchema('project:Address', moveCityToTown)),
  refused('unsupported', undefined, patchDef('builtin:File', [{ op: 'remove', path: '/properties/url' }])), // read-only
  patchDef('Address', moveCityToTown, { dry: true }),
  result({
    ops: [{ op: 'move', definition: 'Address', path: ['city'], to: ['town'] }],
    changed: [1],
    failing: [],
    loss: [0],
  }),
  defs(draft(), { Address: obj({ street: str, city: str }), Unused: obj({ note: str }) }),
  defVersion('Address', 'second-read'),
  patchDef('Address', moveCityToTown, { expect: 'second-read' }),
  see(draft(), 'customers', 'ann', { home: { street: 'Main', town: '' } }),
  setDef('Address', asRead(), { dry: true }),
  result({ ops: [], changed: [], failing: [], loss: [] }),
  setDef('Unused', obj({ note: str, author: str })),
  refused('conflict', [{ table: 'project:Unused' }], deleteDef('Unused', { expect: 'unused-read' })),
  defVersion('Unused', 'unused-reread'),
  deleteDef('Unused', { expect: 'unused-reread' }),
  commit(),
  seedFrom('copy', head()),
  defs(draft(), { Address: obj({ street: str, town: str }) }),
]);

// A copy checks the source row's version: a copy of a row changed since it was read is refused.
chain('copy with the source row version read before a change is conflict; with the current one it copies', [
  table('books', obj({ title: str })),
  put('books', 'dune', { title: 'Dune' }, { label: 'dune-first' }),
  put('books', 'dune', { title: 'Dune Messiah' }, { label: 'dune-now' }),
  refused('conflict', [{ table: 'books', id: 'dune' }], copy('books', 'dune', 'dune-copy', { expect: 'dune-first' })),
  copy('books', 'dune', 'dune-copy', { expect: 'dune-now' }),
  see(draft(), 'books', 'dune-copy', { title: 'Dune Messiah' }),
]);

// An upload checks the row's version: a row changed since it was read is refused, its file stays pending.
chain('upload with a row version read before a change is conflict; with the current one it uploads', [
  table('posts', obj({ title: str, cover: file })),
  put('posts', 'spring', { title: 'Spring', cover: { fileId: 'spring-cover' } }, { label: 'spring-first' }),
  put('posts', 'spring', { title: 'Spring!', cover: { fileId: 'spring-cover' } }, { label: 'spring-now' }),
  refused(
    'conflict',
    [{ table: 'posts', id: 'spring' }],
    upload('posts', 'spring', 'spring-cover', {}, { expect: 'spring-first' }),
  ),
  see(draft(), 'posts', 'spring', { title: 'Spring!', cover: pending('spring-cover') }),
  upload('posts', 'spring', 'spring-cover', {}, { expect: 'spring-now' }),
  see(draft(), 'posts', 'spring', { title: 'Spring!', cover: uploaded('spring-cover') }),
]);
