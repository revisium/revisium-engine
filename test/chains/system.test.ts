// System fields ($ref builtin:id, createdAt, updatedAt, version): projected on read, never taken from a write; the id
// follows a rename; queries sort and filter by them; an edit and its undo is no change; a step that would store one or
// compute from one is refused. Times are not literals: the chains read ids and compare what they can name.
import {
  commit,
  count,
  draft,
  draftInfo,
  migrate,
  patchSchema,
  put,
  query,
  refused,
  rename,
  table,
} from '../dsl/actions.ts';
import { chain } from '../dsl/run.ts';
import { arr, formula as computed, obj, str } from '../dsl/schema.ts';

const system = (field: string) => ({ $ref: `builtin:${field}` });
const notes = obj({ text: str, noteId: system('id'), meta: obj({ created: system('createdAt') }) });
const formula = (expression: string) => computed(expression, { type: 'string' });

chain('system fields: written values are ignored; the id follows a rename; sorts and filters; refused steps', [
  table('notes', notes),
  put('notes', 'shopping', { text: 'Milk', noteId: 'forged-id', meta: { created: '2000-01-01T00:00:00.000Z' } }),
  put('notes', 'reminder', { text: 'Call' }),
  rename('notes', 'shopping', 'groceries'),
  query(draft(), 'notes', { where: { data: { path: 'noteId', equals: 'groceries' } } }, ['groceries']),
  query(draft(), 'notes', { orderBy: { data: { path: 'noteId', direction: 'desc' } } }, ['reminder', 'groceries']),
  count(draft(), 'notes', { data: { path: 'meta.created', equals: '2000-01-01T00:00:00.000Z' } }, 0),
  commit(),
  put('notes', 'reminder', { text: 'Call mum' }),
  put('notes', 'reminder', { text: 'Call' }),
  draftInfo('main', { changes: false }),
  refused(
    'unsupported',
    undefined,
    migrate([{ op: 'add', table: 'notes', path: ['ids'], schema: arr(system('id')), default: [] }]),
  ),
  refused(
    'unsupported',
    undefined,
    migrate([{ op: 'add', table: 'notes', path: ['label'], schema: formula('noteId'), default: '' }]),
  ),
  refused('unsupported', undefined, migrate([{ op: 'cast', table: 'notes', path: ['meta', 'created'], schema: str }])),
]);

// Regression and feature tests (counted apart): casts of built-ins, to the end of the file.
// A cast is to 'number' or 'string' only; onto a system field or a file (any built-in), or off one, it is refused.
const builtins = ['id', 'createdAt', 'updatedAt', 'version', 'File'];
const flip = [
  { op: 'remove', path: '/properties/text/type' },
  { op: 'add', path: '/properties/text/$ref', value: 'builtin:id' },
];
const cast = (path: string[], to: object) => migrate([{ op: 'cast', table: 'notes', path, ...to }]);
chain('casts: a cast onto or off a built-in (system field or file) is refused, as a document save flipping it is', [
  table('notes', obj({ text: str, noteId: system('id'), cover: system('File') })),
  put('notes', 'shopping', { text: 'Milk', cover: { fileId: 'milk-photo' } }),
  ...builtins.map((b) => refused('unsupported', undefined, cast(['text'], { schema: system(b) }))),
  refused('unsupported', undefined, cast(['text'], { to: 'builtin:id' })),
  refused('unsupported', undefined, cast(['noteId'], { to: 'number' })),
  refused('unsupported', undefined, cast(['cover'], { to: 'string' })),
  refused('unsupported', undefined, patchSchema('notes', flip)), // the same field (its x-id kept) as a system field
  refused('cast_failed', [{ table: 'notes', id: 'shopping' }], cast(['text'], { to: 'number' })), // still a plain string
]);

// Coverage gaps: `version` is computed on read, so no query sorts or filters by it; an
// added system field stores nothing, and reads the row's fact.
chain('system fields: a sort or a filter by the row version is refused; one added by a migration reads the row', [
  table('notes', obj({ text: str, rowVersion: system('version') })),
  put('notes', 'reminder', { text: 'Call' }),
  refused('unsupported', undefined, query(draft(), 'notes', { orderBy: { data: { path: 'rowVersion' } } })),
  refused('unsupported', undefined, count(draft(), 'notes', { data: { path: 'rowVersion', equals: 'v1' } })),
  migrate([{ op: 'add', table: 'notes', path: ['created'], schema: system('createdAt'), default: '' }]), // nothing stored
  count(draft(), 'notes', { data: { path: 'created', gt: '2026-01-01' } }, 1),
]);
