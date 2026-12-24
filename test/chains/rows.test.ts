// Row writes on the model's core: identities, versions, refusals.
import { chain } from '../dsl/run.ts';
import {
  batch,
  copy,
  patch,
  commit,
  deleteTable,
  diff,
  draft,
  draftInfo,
  fork,
  head,
  on,
  put,
  refused,
  remove,
  rename,
  rows,
  see,
  table,
} from '../dsl/actions.ts';
import { arr, obj, str } from '../dsl/schema.ts';

chain('rows: rename keeps identity, a removed id put again is a new row; a stale version is refused', [
  table('books', obj({ title: str })),
  put('books', 'dune', { title: 'Dune' }, { label: 'first-edition' }),
  commit({ label: 'published' }),
  rename('books', 'dune', 'dune-messiah'),
  diff(head(), draft(), ['changed books/dune-messiah renamed from dune unmodified']),
  put('books', 'dune-messiah', { title: 'Dune II' }),
  refused(
    'conflict',
    [{ table: 'books', id: 'dune-messiah' }],
    put('books', 'dune-messiah', { title: 'Dune III' }, { expect: 'first-edition' }),
  ),
  remove('books', 'dune-messiah'),
  put('books', 'dune', { title: 'Dune' }),
  diff(head(), draft(), ['added books/dune', 'removed books/dune']),
  fork('sequel', head()),
  on('sequel', put('books', 'dune', { title: 'sequel' }), commit()),
  see(head(), 'books', 'dune', { title: 'Dune' }),
  rows(head('sequel'), 'books', { dune: { title: 'sequel' } }),
]);

chain('rows: edited back, renamed back, added and removed: the Draft has no changes and a commit is refused', [
  table('books', obj({ title: str })),
  put('books', 'dune', { title: 'Dune' }),
  commit(),
  put('books', 'dune', { title: 'Dune II' }),
  put('books', 'dune', { title: 'Dune' }),
  rename('books', 'dune', 'dune-renamed'),
  rename('books', 'dune-renamed', 'dune'),
  put('books', 'short-lived', { title: 'Emma' }),
  remove('books', 'short-lived'),
  draftInfo('main', { changes: false }),
  diff(head(), draft(), []),
  refused('no_changes', undefined, commit()),
  put('books', 'late-addition', { title: 'Ulysses' }),
  draftInfo('main', { changes: true }),
]);

chain('batch: a stale version refuses the whole batch', [
  table('books', obj({ title: str })),
  put('books', 'dune', { title: 'Dune' }, { label: 'read-before-edit' }),
  put('books', 'dune', { title: 'Dune II' }),
  refused(
    'conflict',
    undefined,
    batch([
      {
        table: 'books',
        put: [
          { id: 'emma', data: { title: 'Emma' } },
          { id: 'dune', data: { title: 'Dune III' }, expect: 'read-before-edit' },
        ],
      },
    ]),
  ),
  rows(draft(), 'books', { dune: { title: 'Dune II' } }),
]);

// Regression: an equal put over a row written in an earlier revision is a no-op, like an equal patch.
chain('rows: an equal put changes nothing, so the version read before it still holds', [
  table('books', obj({ title: str })),
  put('books', 'dune', { title: 'Dune' }, { label: 'read-before-put' }),
  commit(),
  put('books', 'dune', { title: 'Dune' }),
  put('books', 'dune', { title: 'Dune II' }, { expect: 'read-before-put' }),
]);

// Regression: a table one side lacks lists the other side's rows, and none written to it on the lacking side.
chain('diff: a table deleted in the Draft lists its Head rows as removed, nothing the Draft wrote to it', [
  table('books', obj({ title: str })),
  put('books', 'dune', { title: 'Dune' }),
  commit(),
  put('books', 'emma', { title: 'Emma' }),
  deleteTable('books'),
  diff(head(), draft(), ['removed books', 'removed books/dune']),
  diff(draft(), head(), ['added books', 'added books/dune']),
]);

// Regression: a batch checks the expected versions before a row given twice, as putMany does.
chain('batch: a stale version is refused as conflict before a row given twice', [
  table('books', obj({ title: str })),
  put('books', 'dune', { title: 'Dune' }, { label: 'read-before-edit' }),
  put('books', 'dune', { title: 'Dune II' }),
  refused(
    'conflict',
    undefined,
    batch([
      {
        table: 'books',
        put: [{ id: 'dune', data: { title: 'Dune III' }, expect: 'read-before-edit' }],
        remove: [{ id: 'dune' }],
      },
    ]),
  ),
]);

// A dictionary takes any key: a pointer the applier should refuse would otherwise write a valid row.
const anyKeys = { type: 'object', additionalProperties: str };
const patched = { a: 'z', b: 'a', 'x/y': 'X', '~1': 'T', tags: ['p', 'q', 'doc'], extras: {} };
const refusedPatches = [
  { op: 'add', path: '/tags/01', value: 'v' },
  { op: 'add', path: '/tags/9', value: 'v' },
  { op: 'replace', path: '/tags/3', value: 'v' },
  { op: 'add', path: '/extras/a~2', value: 'v' },
  { op: 'add', path: '/extras/__proto__', value: 'v' },
  { op: 'replace', path: '/extras/toString', value: 'v' },
  { op: 'replace', path: 'extras', value: patched },
  { op: 'add', path: '/extras/k' },
  { op: 'add', path: '/missing-field/x', value: 'v' },
  { op: 'remove', path: '/missing-field' },
];
chain('row API: patches by pointer (escapes, bounds, own members, move); copy; a batch of more than 2,000 rows', [
  table('documents', obj({ a: str, b: str, 'x/y': str, '~1': str, tags: arr(str), extras: anyKeys })),
  put(
    'documents',
    'doc',
    { a: 'a', b: 'b', 'x/y': 'x', '~1': 'tilde', tags: ['p', 'q'], extras: {} },
    { label: 'before-patches' },
  ),
  patch('documents', 'doc', [
    { op: 'move', from: '/a', path: '/b' },
    { op: 'add', path: '/a', value: 'z' },
    { op: 'replace', path: '/x~1y', value: 'X' },
    { op: 'replace', path: '/~01', value: 'T' },
    { op: 'add', path: '/tags/2', value: 'doc' },
  ]),
  see(draft(), 'documents', 'doc', patched),
  ...refusedPatches.map((o) =>
    refused('invalid_data', [{ table: 'documents', id: 'doc' }], patch('documents', 'doc', [o])),
  ),
  refused('unsupported', undefined, patch('documents', 'doc', [{ op: 'test', path: '/a', value: 'z' }])),
  refused('unsupported', undefined, patch('documents', 'doc', [{ op: 'copy', from: '/a', path: '/b' }])),
  refused(
    'conflict',
    [{ table: 'documents', id: 'doc' }],
    patch('documents', 'doc', [{ op: 'remove', path: '/extras' }], { expect: 'before-patches' }),
  ),
  copy('documents', 'doc', 'doc-copy'),
  refused('exists', undefined, copy('documents', 'doc', 'doc-copy')),
  refused(
    'exists',
    undefined,
    batch([{ table: 'documents', put: [{ id: 'doc', data: patched }], remove: [{ id: 'doc' }] }]),
  ),
  diff(head(), draft(), ['added documents', 'added documents/doc', 'added documents/doc-copy']),
  refused(
    'too_large',
    undefined,
    batch([{ table: 'documents', put: Array.from({ length: 2001 }, (_, i) => ({ id: `n${i}`, data: {} })) }]),
  ),
]);

// Regression and feature tests (counted apart): the order of batch refusals, to the end of the file.
// In a batch, a stale expect is a conflict before a missing table is not_found, in either order of the entries.
const staleNote = { table: 'notes', put: [{ id: 'monday', data: { title: 'late' }, expect: 'before-edit' }] };
const missingTable = { table: 'no-such-table', put: [{ id: 'monday', data: {} }] };
chain('batch: a batch with a stale expect and a missing table is a conflict, whatever the order', [
  table('notes', obj({ title: str })),
  put('notes', 'monday', { title: 'Monday' }, { label: 'before-edit' }),
  put('notes', 'monday', { title: 'Monday, edited' }),
  refused('conflict', [{ table: 'notes', id: 'monday' }], batch([missingTable, staleNote])),
  refused('conflict', [{ table: 'notes', id: 'monday' }], batch([staleNote, missingTable])),
]);

// A row given twice in one batch is refused `exists`, naming it.
chain('batch: a row given twice in one batch is refused as exists, naming that row', [
  table('notes', obj({ title: str })),
  refused(
    'exists',
    [{ table: 'notes', id: 'monday' }],
    batch([
      { table: 'notes', put: [{ id: 'tuesday', data: { title: 'Tuesday' } }] },
      { table: 'notes', put: [{ id: 'monday', data: { title: 'Monday' } }], remove: [{ id: 'monday' }] },
    ]),
  ),
]);
