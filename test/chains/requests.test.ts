// Requests: idempotent calls by request id (per project), expectDraft, admission.
import create from '@revisium/engine';
import { chain } from '../dsl/run.ts';
import {
  as,
  batch,
  commit,
  copy,
  count,
  draft,
  draftInfo,
  migrate,
  nowait,
  patch,
  patchMany,
  project,
  put,
  refused,
  remove,
  removeMany,
  see,
  draftVersion,
  table,
} from '../dsl/actions.ts';
import { DB, engine, PLUGINS, type Eng } from '../harness/db.ts';
import { num, obj } from '../dsl/schema.ts';

const add = (k: string) => migrate([{ table: 'counters', op: 'add', path: [k], schema: num, default: 0 }]);

chain('requests: one effect per request id and project; the same call again returns its first result', [
  table('counters', obj({ value: num })),
  as({ request: 'put-once' }, put('counters', 'clicks', { value: 1 })),
  put('counters', 'clicks', { value: 2 }),
  as({ request: 'put-once' }, put('counters', 'clicks', { value: 1 })), // replayed: nothing written
  see(draft(), 'counters', 'clicks', { value: 2 }),
  refused('conflict', undefined, as({ request: 'put-once' }, put('counters', 'clicks', { value: 3 }))),
  refused('unsupported', undefined, as({ request: 'read-once' }, see(draft(), 'counters', 'clicks'))),
  as({ request: 'add-field' }, nowait(add('extra'))),
  as({ request: 'add-field' }, add('extra')), // `wait` is not part of the call
  as(
    { request: 'patch-once' },
    nowait(patchMany('counters', ['clicks'], [{ op: 'replace', path: '/value', value: 2 }])),
  ),
  as({ request: 'patch-once' }, patchMany('counters', ['clicks'], [{ op: 'replace', path: '/value', value: 2 }])),
  as({ request: 'commit-once' }, commit()),
  put('counters', 'views', { value: 1, extra: 0 }),
  as({ request: 'commit-once' }, commit()), // its revision again; views stays in the Draft
  draftInfo('main', { changes: true }),
  put('counters', 'clicks', { value: 7, extra: 0 }),
  put('counters', 'clicks', { value: 2, extra: 0 }),
  refused('no_changes', undefined, commit({ select: [{ table: 'counters', id: 'clicks' }] })), // clicks is as at Head
  remove('counters', 'views'),
  draftInfo('main', { changes: false }), // written, but net nothing
  refused('no_changes', undefined, commit()),
  project('other-project'),
  table('counters', obj({ value: num })),
  as({ request: 'put-once' }, put('counters', 'clicks', { value: 5 })), // another project: another id
  see(draft(), 'counters', 'clicks', { value: 5 }),
]);

chain('expectDraft: a write to a Draft that moved since that version is refused; a replay comes before the check', [
  table('counters', obj({ value: num })),
  commit(),
  put('counters', 'committed', { value: 1 }),
  draftVersion('main', 'before-commit'), // one write into this Draft
  commit(),
  put('counters', 'next', { value: 1 }), // one write into the next
  refused('conflict', undefined, as({ expectDraft: '#before-commit' }, put('counters', 'next', { value: 2 }))),
  draftVersion('main', 'before-write'),
  put('counters', 'moving', { value: 0 }), // a write moves the version within one Draft
  refused('conflict', undefined, as({ expectDraft: '#before-write' }, put('counters', 'late', { value: 1 }))),
  draftVersion('main', 'before-guarded-commit'),
  as({ request: 'guarded-commit', expectDraft: '#before-guarded-commit' }, commit()),
  put('counters', 'moving', { value: 1 }),
  as({ request: 'guarded-commit', expectDraft: '#before-guarded-commit' }, commit()),
]);

const ROWS = ['patch', 'patchMany', 'removeMany', 'copy', 'count', 'batch'];
const admit = (o: { op: string; args: unknown[] }) =>
  !(o.op === 'createProject' && `${o.args[0]}`.endsWith('_no')) && !ROWS.includes(o.op);
await engine(); // the lane's database is made first (a fresh lane has none)
const guarded: Eng = create(DB, PLUGINS, { admit });
await guarded.init();
chain(
  'admission: the host refuses a call, root methods included',
  [
    refused('forbidden', undefined, project('no')),
    project('yes'),
    table('counters', obj({ value: num })),
    put('counters', 'clicks', { value: 1 }),
    refused('forbidden', undefined, patch('counters', 'clicks', [{ op: 'replace', path: '/value', value: 2 }])),
    refused('forbidden', undefined, patchMany('counters', ['clicks'], [{ op: 'replace', path: '/value', value: 2 }])),
    refused('forbidden', undefined, removeMany('counters', ['clicks'])),
    refused('forbidden', undefined, copy('counters', 'clicks', 'copy')),
    refused('forbidden', undefined, count(draft(), 'counters')),
    refused('forbidden', undefined, batch([{ table: 'counters', remove: [{ id: 'clicks' }] }])),
  ],
  { engine: guarded, model: false },
);

// Regression and feature tests (counted apart): how `create` takes the host's hook, to the end of the file.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Hook } from '@revisium/engine';
import { q, sleep } from '../harness/db.ts';

void test('admit is called as a method of the options it came with', async () => {
  const options = {
    worker: false,
    deny: true,
    admit(this: { deny: boolean }) {
      return !this.deny;
    },
  };
  const e = create(DB, PLUGINS, options);
  try {
    await assert.rejects(e.projects(), { code: 'forbidden' });
  } finally {
    await e.close();
  }
});

void test('admit is read once, by create: replacing it later changes nothing', async () => {
  const options: { worker: boolean; admit: Hook } = { worker: false, admit: () => true };
  const e = create(DB, PLUGINS, options);
  try {
    options.admit = () => false;
    assert.ok(Array.isArray(await e.projects()));
  } finally {
    await e.close();
  }
});

void test('an admit getter that throws fails create before a worker starts or connects', async () => {
  const url = new URL(DB);
  url.searchParams.set('application_name', `throwing-admit-${process.pid}`);
  const options = {
    get admit(): Hook {
      throw new Error('no hook');
    },
  };
  assert.throws(() => create(url.toString(), PLUGINS, options), /no hook/);
  await sleep(1000);
  const opened = await q('select from pg_stat_activity where application_name = $1', [
    url.searchParams.get('application_name'),
  ]);
  assert.equal(opened.length, 0);
});

void test('a call takes its options when it is made: a change to the object after the call is not seen', async () => {
  const e = await engine();
  const project = `options-at-call-${process.pid}`;
  await e.createProject(project);
  const p = await e.project(project);
  await p.createTable('main', 'counters', obj({ value: num }));
  const { version } = await p.put('main', 'counters', 'clicks', { value: 1 });
  const options = { expect: version };
  const written = p.put('main', 'counters', 'clicks', { value: 2 }, options);
  options.expect = 'not-the-version';
  await written;
  assert.deepEqual((await p.get({ branch: 'main', at: 'draft' }, 'counters', 'clicks'))?.data, { value: 2 });
});

void test('a partial revert takes a select that is not enumerable: an edit it does not select stays', async () => {
  const e = await engine();
  const project = `hidden-select-${process.pid}`;
  await e.createProject(project);
  const p = await e.project(project);
  await p.createTable('main', 'counters', obj({ value: num }));
  await p.put('main', 'counters', 'clicks', { value: 1 });
  await p.put('main', 'counters', 'views', { value: 1 });
  await p.commit('main');
  await p.put('main', 'counters', 'clicks', { value: 2 });
  await p.put('main', 'counters', 'views', { value: 2 });
  const options = Object.defineProperty({}, 'select', { value: [{ table: 'counters', id: 'clicks' }] });
  await p.revert('main', options);
  const value = async (id: string) => (await p.get({ branch: 'main', at: 'draft' }, 'counters', id))?.data;
  assert.deepEqual(await value('clicks'), { value: 1 });
  assert.deepEqual(await value('views'), { value: 2 });
});

void test('with binds its context when it is called: a request id changed during admission does not reach the call', async () => {
  const context = { request: 'bound-first' };
  const admit = ({ op }: { op: string }) => {
    if (op === 'put') {
      context.request = 'bound-second';
    }
    return true;
  };
  const e = create(DB, PLUGINS, { worker: false, admit });
  try {
    const project = `bound-context-${process.pid}`;
    await e.createProject(project);
    const p = await e.project(project);
    await p.createTable('main', 'counters', obj({ value: num }));
    await p.with(context).put('main', 'counters', 'clicks', { value: 1 });
    await p.put('main', 'counters', 'clicks', { value: 5 });
    await p.with({ request: 'bound-first' }).put('main', 'counters', 'clicks', { value: 1 }); // a replay
    assert.deepEqual((await p.get({ branch: 'main', at: 'draft' }, 'counters', 'clicks'))?.data, { value: 5 });
  } finally {
    await e.close();
  }
});
