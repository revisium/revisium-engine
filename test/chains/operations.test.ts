// Regression and feature tests (counted apart): operations and their results, the whole file.
// Operations and their results: patchMany and removeMany report the rows they wrote, in the call or by a job, waited for
// or waited for later; a migration reports what its dry run reported; a squash names the revisions it removed. A
// branch's jobs page by page, its finished ones apart; a queued job is cancelled, a recompute never.
import { chain } from '../dsl/run.ts';
import {
  cancel,
  cancelPending,
  commit,
  finishedJobs,
  job,
  jobs,
  migrate,
  nowait,
  patchMany,
  put,
  putMany,
  refused,
  removeMany,
  result,
  settle,
  squash,
  table,
  waitJob,
} from '../dsl/actions.ts';
import { formula, link, num, obj, str } from '../dsl/schema.ts';

// Tasks `task-<from>` … `task-<to - 1>`, all in one status.
const tasks = (from: number, to: number, status: string) =>
  Array.from({ length: to - from }, (_, k) => {
    const n = String(from + k).padStart(3, '0');
    return { id: `task-${n}`, data: { title: `Task ${n}`, status } };
  });
const ids = (from: number, to: number) => tasks(from, to, '').map((t) => t.id);
const markDone = [{ op: 'replace', path: '/status', value: 'done' }];
const reopen = [{ op: 'replace', path: '/status', value: 'open' }];

chain('operations: patchMany and removeMany report the rows they wrote, in the call and by a job, waited or not', [
  table('tasks', obj({ title: str, status: str })),
  putMany('tasks', [...tasks(0, 2, 'open'), ...tasks(2, 3, 'done')]),
  patchMany('tasks', ids(0, 3), markDone), // in the call: three rows read, two of them changed
  result({ rows: 2 }),
  nowait(removeMany('tasks', ['task-000'])), // in the call: done at once
  result({ rows: 1 }),
  putMany('tasks', [...tasks(3, 403, 'open'), ...tasks(403, 603, 'done')]),
  patchMany('tasks', { where: {} }, markDone), // a job: 602 rows read, 400 of them changed
  result({ rows: 400 }),
  nowait(patchMany('tasks', { where: {} }, reopen, { label: 'reopen-all' })),
  settle(),
  waitJob('reopen-all'),
  result({ rows: 602 }),
  nowait(removeMany('tasks', ids(1, 502), { label: 'clear-old' })),
  settle(),
  waitJob('clear-old'),
  result({ rows: 501 }),
  removeMany('tasks', { where: {} }), // the 101 left: in the call
  result({ rows: 101 }),
]);

const removePages = [{ table: 'books', op: 'remove', path: ['pages'] }];
const addYear = [{ table: 'books', op: 'add', path: ['year'], schema: num, default: 0 }];
const pagesReport = { ops: removePages, changed: [3], failing: [], loss: [1] };
const yearReport = { ops: addYear, changed: [3], failing: [], loss: [0] };

chain('operations: a migration reports what its dry run reported, waited for or waited for later', [
  table('books', obj({ title: str, pages: num })),
  putMany('books', [
    { id: 'war-and-peace', data: { title: 'War and Peace', pages: 1225 } },
    { id: 'anna-karenina', data: { title: 'Anna Karenina', pages: 864 } },
  ]),
  commit(),
  put('books', 'the-idiot', { title: 'The Idiot', pages: 656 }), // pending: its pages are a loss
  migrate(removePages, { dry: true }),
  result(pagesReport),
  migrate(removePages, { allowLoss: true }),
  result(pagesReport),
  commit(),
  migrate(addYear, { dry: true }),
  result(yearReport),
  nowait(migrate(addYear, { label: 'adding-year' })),
  settle(),
  waitJob('adding-year'),
  result(yearReport),
]);

chain('operations: a squash reports the revisions it removed, waited for or waited for later; finished jobs listed', [
  table('notes', obj({ text: str })),
  put('notes', 'plan', { text: 'Monday' }),
  commit({ label: 'first-draft' }),
  put('notes', 'plan', { text: 'Tuesday' }),
  commit({ label: 'second-draft' }),
  put('notes', 'plan', { text: 'Wednesday' }),
  commit({ label: 'third-draft' }),
  put('notes', 'plan', { text: 'Thursday' }),
  commit({ label: 'final' }),
  squash({ before: 'second-draft' }),
  result({ removed: ['?', 'first-draft'] }), // the project's first revision has no label
  nowait(squash({ before: 'final', label: 'tidy-history' })),
  settle(),
  waitJob('tidy-history'),
  result({ removed: ['second-draft', 'third-draft'] }),
  finishedJobs('main', ['squash done', 'squash done']),
]);

chain(
  "operations: a branch's jobs page by page, finished ones apart; a queued job cancelled; a recompute cannot be",
  [
    table('authors', obj({ name: str })),
    table('books', obj({ title: str, author: link('authors'), year: num })), // its link's index: a job
    put('authors', 'tolstoy', { name: 'Leo Tolstoy' }),
    commit({ label: 'tolstoy-added' }),
    put('authors', 'chekhov', { name: 'Anton Chekhov' }),
    commit({ label: 'chekhov-added' }),
    nowait(squash({ before: 'chekhov-added', label: 'tidy-history' })),
    nowait(migrate([{ table: 'books', op: 'remove', path: ['year'] }], { label: 'remove-year' })),
    jobs('main', ['index', 'squash', 'migrate']), // pages of two
    job('remove-year', 'queued'),
    cancel('remove-year'),
    result('cancelled'),
    jobs('main', ['index', 'squash']),
    finishedJobs('main', ['migrate cancelled']),
    settle(),
    finishedJobs('main', ['index done', 'squash done', 'migrate cancelled']),
    table('products', obj({ cost: num, units: num, price: formula('cost / units') })),
    table('lines', obj({ product: link('products'), unit: formula('product.price') })),
    settle(),
    put('products', 'kettle', { cost: 1, units: 1 }),
    putMany(
      'lines',
      ids(0, 501).map((id) => ({ id, data: { product: 'kettle' } })),
    ),
    put('products', 'kettle', { cost: 2, units: 1 }, { label: 'kettle-repriced' }), // 501 dependants: a recompute job
    jobs('main', ['recompute']),
    refused('unsupported', undefined, cancelPending('kettle-repriced')),
  ],
  { paused: true, model: false },
);
