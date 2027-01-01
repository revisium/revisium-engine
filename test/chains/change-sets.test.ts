// Change sets and history with literals: named selections of a Draft (one set per row, following renames) published as
// partial commits or dropped with a revert; a row's history along the lineage.
import { chain } from '../dsl/run.ts';
import {
  addToSet,
  commit,
  createSet,
  draft,
  dropSet,
  history,
  project,
  publishSet,
  put,
  putMany,
  refused,
  remove,
  rename,
  rev,
  removeFromSet,
  revisions,
  see,
  sets,
  table,
} from '../dsl/actions.ts';
import { link, obj, str } from '../dsl/schema.ts';

const doc = (title: string, owner = 'ann') => ({ title, owner });
chain('change sets: one set per row, follow renames; publish is a partial commit; drop may revert; history', [
  table('users', obj({ name: str })),
  table('docs', obj({ title: str, owner: link('users') })),
  put('users', 'ann', { name: 'ann' }),
  putMany(
    'docs',
    ['guide', 'faq', 'notes'].map((id) => ({ id, data: doc(id) })),
  ),
  commit({ label: 'first-release' }),
  createSet('spring'),
  createSet('fixes'),
  refused('exists', undefined, createSet('spring')),
  put('users', 'bob', { name: 'bob' }),
  put('docs', 'guide', doc('guide spring', 'bob')),
  put('docs', 'faq', doc('faq spring')),
  put('docs', 'notes', doc('notes fix', 'bob')),
  addToSet('spring', [
    { table: 'docs', id: 'guide' },
    { table: 'docs', id: 'faq' },
    { table: 'docs', id: 'guide' },
  ]),
  addToSet('fixes', [
    { table: 'docs', id: 'notes', path: ['title'] },
    { table: 'docs', id: 'notes', path: ['owner'] },
  ]),
  refused('not_found', undefined, addToSet('fixes', [{ table: 'users', id: 'ann' }])),
  refused(
    'exists',
    [{ table: 'docs', id: 'guide', path: ['title'] }],
    addToSet('fixes', [{ table: 'docs', id: 'guide', path: ['title'] }]),
  ),
  removeFromSet('fixes', [{ table: 'docs', id: 'notes', path: ['owner'] }]),
  rename('docs', 'faq', 'faq-renamed'),
  sets('main', { fixes: ['docs/notes:title'], spring: ['docs/guide', 'docs/faq-renamed'] }),
  refused('incomplete_selection', [{ table: 'users', id: 'bob' }], publishSet('spring')),
  addToSet('spring', [{ table: 'users', id: 'bob' }]),
  publishSet('spring', { label: 'spring-release' }),
  publishSet('fixes', { label: 'fixes-release' }),
  see(draft(), 'docs', 'notes', doc('notes fix', 'bob')),
  sets('main', {}),
  createSet('abandoned'),
  dropSet('abandoned'), // without revert: only the name goes
  createSet('scratch'),
  put('docs', 'guide', doc('guide again')),
  put('docs', 'notes', doc('notes')),
  addToSet('scratch', [{ table: 'docs', id: 'guide' }]),
  dropSet('scratch', { revert: true }),
  see(draft(), 'docs', 'guide', doc('guide spring', 'bob')),
  history(draft(), 'docs', 'faq-renamed', ['spring-release changed from faq', 'first-release added']),
  history(draft(), 'docs', 'notes', ['draft changed', 'fixes-release changed', 'first-release added']),
  history(draft(), 'docs', undefined, ['first-release added']),
  revisions('main', ['fixes-release', 'spring-release', 'first-release', '?']),
  project('other-project'),
  refused('not_found', undefined, see(rev('first-release'), 'docs', 'guide')),
]);

// Regression and feature tests (counted apart): set items, to the end of the file.
// A set item that stopped being a change (written back to Head, an added row removed) leaves for good.
chain('a change written back to the Head value leaves its set and does not come back with a later change', [
  table('docs', obj({ title: str })),
  put('docs', 'guide', { title: 'Guide' }),
  commit(),
  createSet('spring'),
  put('docs', 'guide', { title: 'Guide, spring' }),
  put('docs', 'faq', { title: 'FAQ' }),
  addToSet('spring', [
    { table: 'docs', id: 'guide' },
    { table: 'docs', id: 'faq' },
  ]),
  put('docs', 'guide', { title: 'Guide' }),
  remove('docs', 'faq'),
  sets('main', { spring: [] }),
  put('docs', 'guide', { title: 'Guide, summer' }),
  put('docs', 'faq', { title: 'FAQ, summer' }),
  sets('main', { spring: [] }),
  refused('no_changes', undefined, publishSet('spring')),
]);

// Coverage gaps: a set item naming a table only.
chain('change sets: an item naming a table only reads as the table; publishing it commits the table', [
  table('docs', obj({ title: str })),
  commit(),
  table('glossary', obj({ term: str })),
  createSet('reference'),
  addToSet('reference', [{ table: 'glossary' }]),
  sets('main', { reference: ['glossary'] }),
  publishSet('reference'),
  sets('main', {}),
]);
