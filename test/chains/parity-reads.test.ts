// Regression and feature tests (counted apart): revision reads, row times and diff counts, the whole file.
// Reads the production core needs: a revision by its id (its branch, parent, next, forks, pin, message; the root also
// names its project); every row read shows when the row was created and last changed, and queries filter and sort by
// those times (a big table through a declared index); diff counts its changes without listing them (with the revision
// chain).
import { chain } from '../dsl/run.ts';
import {
  commit,
  count,
  diffSummary,
  draft,
  find,
  fork,
  head,
  indexes,
  on,
  patch,
  pin,
  project,
  put,
  putMany,
  query,
  refused,
  remove,
  rev,
  rename,
  revision,
  settle,
  squash,
  table,
  times,
} from '../dsl/actions.ts';
import { arr, link, obj, str } from '../dsl/schema.ts';

const books = obj({ title: str });
// diff's counts: rows by kind per table and in total, a table's own change as `table`; the adapter checks every diff
// a chain reads (random chains too) against its list counted.
const none = { added: 0, removed: 0, changed: 0 };

// The shop's main branch: opening → restock (forked twice, pinned) → reprint → clearance. A squash keeps the Head and the
// pinned, forked restock; opening and reprint go. Another project's handle does not find the shop's revisions
// ('elsewhere'); the root does. The parent of the first commit is the project's first revision, the built-ins ('?').
chain('revision() of a first, a middle, a squashed-away and a foreign revision; diff counts', [
  table('books', books),
  put('books', 'dune', { title: 'Dune' }),
  diffSummary(head(), draft(), {
    total: { ...none, added: 1 },
    tables: { books: { ...none, added: 1, table: 'added' } },
  }),
  commit({ label: 'opening', message: 'The shop opens' }),
  put('books', 'emma', { title: 'Emma' }),
  commit({ label: 'restock' }),
  fork('autumn-sale', head()),
  fork('archive', head()),
  pin('restock', 'audit'),
  put('books', 'dune', { title: 'Dune Messiah' }),
  commit({ label: 'reprint' }),
  remove('books', 'emma'),
  commit({ label: 'clearance' }),
  on('autumn-sale', put('books', 'ulysses', { title: 'Ulysses' }), commit({ label: 'sale-start' })),
  diffSummary(rev('opening'), head(), { total: { ...none, changed: 1 }, tables: { books: { ...none, changed: 1 } } }), // emma came and went
  revision('opening', 'opening main parent:? next:restock forks:- message:The shop opens project:p'),
  revision('restock', 'restock main parent:opening next:reprint forks:archive,autumn-sale pin:audit project:p'),
  revision('clearance', 'clearance main parent:reprint forks:- project:p'),
  revision('sale-start', 'sale-start autumn-sale parent:restock forks:- project:p'),
  squash({ policy: { keepLast: 1 } }),
  refused('not_found', undefined, revision('opening')),
  refused('not_found', undefined, revision('reprint')),
  revision('restock', 'restock main parent:- next:clearance forks:archive,autumn-sale pin:audit project:p'),
  revision('clearance', 'clearance main parent:restock forks:- project:p'),
  project('other-shop'),
  table('books', books),
  commit({ label: 'other-opening' }),
  revision('restock', 'restock main parent:- next:clearance forks:archive,autumn-sale pin:audit project:p elsewhere'),
  revision('other-opening', 'other-opening main parent:? forks:- project:other-shop'),
  refused('not_found', undefined, revision('reprint')),
]);

// `made` and `edited` are system fields: the row's times as the schema shows them. Three notes written one after the
// other, then alpha edited: its updatedAt moves, its createdAt stays; a rename changes no data, so neither moves.
const notes = obj({ text: str, made: { $ref: 'builtin:createdAt' }, edited: { $ref: 'builtin:updatedAt' } });
const [unedited, edited] = ['edited made / edited made', 'made / edited'];
chain('times: every read shows the row times its system fields show; queries filter and sort by them', [
  table('notes', notes),
  put('notes', 'alpha', { text: 'milk' }),
  put('notes', 'beta', { text: 'bread' }),
  put('notes', 'gamma', { text: 'milk and bread' }),
  commit(),
  patch('notes', 'alpha', [{ op: 'replace', path: '/text', value: 'oat milk' }]),
  times(draft(), 'notes', 'milk', { alpha: edited, beta: unedited, gamma: unedited }),
  times(head(), 'notes', 'milk', { alpha: unedited, beta: unedited, gamma: unedited }),
  query(draft(), 'notes', { orderBy: { createdAt: 'desc' } }, ['gamma', 'beta', 'alpha']),
  query(draft(), 'notes', { orderBy: { updatedAt: 'desc' } }, ['alpha', 'gamma', 'beta']),
  query(draft(), 'notes', { where: { createdAt: { lt: '2000-01-01' } } }, []),
  query(draft(), 'notes', { where: { updatedAt: { gte: '2000' }, data: { path: 'text', string_contains: 'milk' } } }, [
    'alpha',
    'gamma',
  ]),
  count(draft(), 'notes', { createdAt: { startsWith: '2' } }, 3),
  rename('notes', 'beta', 'rye-bread'),
  times(draft(), 'notes', 'milk', { alpha: edited, gamma: unedited, 'rye-bread': unedited }),
  refused('unsupported', undefined, find(draft(), 'builtin:createdAt', { where: { createdAt: { gt: '2000' } } })),
  refused('unsupported', undefined, query(draft(), 'notes', { where: { created: { gt: '2000' } } })),
]);

// Six events written in one transaction share their times: ties go by id, in the direction of the sort.
const events = ['e1', 'e2', 'e3', 'e4', 'e5', 'e6'].map((id, i) => ({
  id,
  data: { kind: i % 2 ? 'logout' : 'login' },
}));
const byTime = [{ fields: ['createdAt'] }, { fields: [['kind'], 'updatedAt'] }];
const logouts = { where: { data: { path: 'kind', equals: 'logout' } }, orderBy: { updatedAt: 'desc' } };
chain(
  'times: a big table sorts and filters by a time only through a declared index on it',
  [
    table('events', { ...obj({ kind: str }), 'x-indexes': byTime }),
    putMany('events', events),
    settle(), // the declared indexes build in a job of their own
    indexes(draft(), 'events', [
      { fields: [['createdAt']], state: 'ready' }, // a row's time as a path, as every field
      { fields: [['kind'], ['updatedAt']], state: 'ready' },
    ]),
    query(draft(), 'events', { orderBy: { createdAt: 'desc' }, take: 2 }, ['e6', 'e5']),
    query(draft(), 'events', { where: { createdAt: { gte: '2' } }, orderBy: { createdAt: 'asc' }, take: 2 }, [
      'e1',
      'e2',
    ]),
    query(draft(), 'events', logouts, ['e6', 'e4', 'e2']),
    refused('scan_refused', undefined, query(draft(), 'events', { orderBy: { updatedAt: 'desc' } })),
    refused('scan_refused', undefined, query(draft(), 'events', { where: { updatedAt: { gt: '2' } } })),
    refused('scan_refused', undefined, query(draft(), 'events', { where: { createdAt: { startsWith: '2' } } })),
  ],
  { scanLimit: 5 },
);

// What `indexes` lists for each kind: a search entry (no fields), an ordered entry, a set entry, and the implicit index
// of a link field nobody declared.
const declared = [{ fields: [['tags', '*']] }, { fields: [['title'], 'updatedAt'] }, { kind: 'search' }];
chain('indexes: a search entry has no fields; ordered, set and implicit entries list paths', [
  table('authors', obj({ name: str })),
  table('books', { ...obj({ title: str, tags: arr(str), author: link('authors') }), 'x-indexes': declared }),
  settle(),
  indexes(draft(), 'books', [
    { fields: [['tags', '*']], state: 'ready' },
    { fields: [['title'], ['updatedAt']], state: 'ready' },
    { kind: 'search', state: 'ready' },
    { fields: [['author']], implicit: true, state: 'ready' },
  ]),
]);
