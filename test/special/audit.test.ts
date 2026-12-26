// Regression and feature tests (counted apart): recorders, the whole file.
// With the test recorder (harness/recorder.ts): a recorder that fails leaves the engine as it was; a recorder
// costs no statement where it takes nothing, and none at all is a baseline engine; a replay group rolled back to its
// savepoint leaves no facts behind.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterEach, test } from 'node:test';
import create, {
  EngineError,
  type At,
  type Engine,
  type Op,
  type Plugin,
  type Recorder,
  audit as module,
  type AuditAdmin,
  type AuditApi,
  type AuditEvent,
  type By,
  type Level,
  type LogFilter,
} from '@revisium/engine';
import type { Q, Storage } from '../../src/plugins/authoring.ts';
import { closeAll, DB, engine, PLUGINS, q, side, until } from '../harness/db.ts';
import { auditInvariants, recorder } from '../harness/recorder.ts';
import { num, obj, str } from '../dsl/schema.ts';
import { journalInvariants } from '../invariants/audit.ts';

const draft = { branch: 'main', at: 'draft' } as const;
const ADD_PAGES: Op[] = [{ table: 'books', op: 'add', path: ['pages'], schema: num, default: 0 }];
const opened: Engine[] = [];
const held: pg.PoolClient[] = []; // a failed test's gate, let go before the engines close
// Each test's engines and side connections closed when it ends (else every test's stay open until the file ends).
afterEach(async () => {
  for (const c of held.splice(0))
    await c.query('rollback').then(
      () => c.release(),
      () => undefined,
    );
  for (const e of opened.splice(0)) await e.close();
  await closeAll();
});

// Every statement the engines of this process send, counted while `counting.on`.
const counting = { on: false, n: 0 };
const send = pg.Client.prototype.query as (...a: any[]) => any;
pg.Client.prototype.query = function (this: pg.Client, ...a: any[]) {
  if (counting.on) counting.n++;
  return send.apply(this, a);
} as any;
async function statements(fn: () => Promise<unknown>) {
  Object.assign(counting, { on: true, n: 0 });
  await fn().finally(() => (counting.on = false));
  return counting.n;
}

// An engine over its own database (`<lane db>_audit_<name>`), its worker off unless asked, with this recorder (the audit
// module, the test's own, or none), and these plugins besides the shipped ones.
async function audited<R extends Recorder | undefined>(
  name: string,
  audit: R,
  o: { worker?: boolean; plugins?: Plugin[] } = {},
) {
  const url = `${DB}_audit_${name}`;
  await engine(url, { worker: false }); // the database made and initialised (without the module)
  const e = create(url, [...PLUGINS, ...(o.plugins ?? [])], {
    worker: o.worker ?? false,
    audit,
  });
  opened.push(e);
  await e.init();
  await e.createTable('main', 'books', obj({ title: str }));
  await e.putMany('main', 'books', [
    { id: 'war-and-peace', data: { title: 'War and Peace' } },
    { id: 'anna-karenina', data: { title: 'Anna Karenina' } },
  ]);
  await e.commit('main');
  return { e, url };
}
const titles = async (e: Engine) =>
  (await e.list(draft, 'books')).items.map((r) => `${r.id}: ${(r.data as { title: string }).title}`);
const kept = async (url: string) => await q('select op, fact->>$1 as kind from facts_log order by n', ['kind'], url);

// First, while no other engine of this process runs a worker (every statement of the process is counted).
void test('audit-statements: no recorder costs nothing; one taking no rows costs nothing on a row write', async () => {
  // `strangers`: each write by an actor never seen before
  const writes = (e: Engine, strangers: boolean) => {
    const by = () => (strangers ? e.with({ actor: { id: randomUUID() } }) : e);
    return [
      () => by().put('main', 'books', 'war-and-peace', { title: 'War and Peace, revised' }),
      () => by().putMany('main', 'books', [{ id: 'the-idiot', data: { title: 'The Idiot' } }]),
      () => by().rename('main', 'books', 'the-idiot', 'idiot'),
      () => by().remove('main', 'books', 'idiot'),
    ];
  };
  const costs = async (e: Engine, strangers = false) => {
    await e.put('main', 'books', 'anna-karenina', { title: 'Anna' }); // the catalog read, the pool's clients opened
    const out: number[] = [];
    for (const write of writes(e, strangers)) out.push(await statements(write));
    return out;
  };
  const none = await costs((await audited('statements_none', undefined)).e);
  const noRows = await costs((await audited('statements_no_rows', recorder({ takes: ['commit'], quiet: true }))).e);
  const all = await costs((await audited('statements_all', recorder({}))).e);
  assert.deepEqual(none, [12, 12, 11, 13], 'the baseline: statements per write as on master');
  assert.deepEqual(noRows, none, 'a recorder that takes no rows: not one statement more');
  const moduleAtChanges = await costs((await audited('statements_module', module({ level: 'changes' }))).e, true);
  assert.deepEqual(moduleAtChanges, none, 'the audit module at changes: not one statement more, by new actors');
  const moduleAtEdits = await costs((await audited('statements_edits', module({ level: 'edits' }))).e, true);
  assert.deepEqual(
    moduleAtEdits,
    none.map((n) => n + 1),
    'the audit module at edits: one statement more, its edit and actor together',
  );
  assert.deepEqual(
    all,
    none.map((n) => n + 1),
    'a recorder that takes rows: its own insert only',
  );
});

void test('audit-atomic: a recorder that fails refuses the call or retries the job step; nothing it saw is left', async () => {
  const { e, url } = await audited('atomic', recorder({ failOn: 'put', tickOn: 'commit' }), { worker: true });
  const before = await titles(e);
  const recordsBefore = await kept(url);
  await assert.rejects(e.put('main', 'books', 'war-and-peace', { title: 'Peace' }), /the recorder fails at put/);
  assert.deepEqual(await titles(e), before, 'the write is rolled back with the record');
  assert.deepEqual(await kept(url), recordsBefore, 'nothing recorded');
  await e.put('main', 'books', 'war-and-peace', { title: 'Peace' }); // the recorder fails once
  assert.deepEqual(await titles(e), ['anna-karenina: Anna Karenina', 'war-and-peace: Peace']);
  // A job's step whose record fails is rolled back and run again: its rows are written and recorded once.
  const failing = await audited('atomic_job', recorder({ failOn: 'job patchMany' }), { worker: true });
  const many = Array.from({ length: 600 }, (_, i) => ({ id: `book-${i}`, data: { title: `Book ${i}` } }));
  await failing.e.putMany('main', 'books', many);
  const { job } = await failing.e.patchMany(
    'main',
    'books',
    { where: {} },
    [{ op: 'replace', path: '/title', value: 'Untitled' }],
    { wait: false },
  );
  assert.deepEqual(((await failing.e.waitJob(job!)) as { result: object }).result, { rows: 602 });
  assert.ok((await titles(failing.e)).every((t) => t.endsWith(': Untitled')));
  assert.deepEqual(await auditInvariants(failing.url), []);
  // the commit queued the recorder's upkeep step, run by the worker
  await e.commit('main');
  await until('the upkeep step ran', async () => (await kept(url)).some((r) => r.op === 'tick'));
});

// A plugin that refuses, inside a job, a row titled 'refused once' the first time it is shown one; its job steps wait
// at a gate a test holds.
const SCAN_GATE = 61_101;
let refusals = 0;
const GATE: Storage<Q> = { name: 'gate', format: 1, ddl: 'create table gate_unused (x int)', open: (c: Q) => c };
const refusingOnce: Plugin = {
  keyword: 'x-refusing',
  storage: GATE,
  async prepare(ctx, e) {
    if (ctx.job && e.kind === 'rows') await ctx.own(GATE).query('select pg_advisory_xact_lock_shared($1)', [SCAN_GATE]);
  },
  async before(ctx, e) {
    const refused = e.kind === 'rows' && ctx.job ? e.rows.filter((r: any) => r.data.title === 'refused once') : [];
    if (refused.length && !refusals++)
      throw new EngineError('invalid_data', 'refused once in a job', [{ table: 'books', id: refused[0].id }]);
  },
};

void test('audit-replay: a replay group refused once is rolled back to its savepoint; the job records each row once', async () => {
  const { e, url } = await audited('replay', recorder({}), { worker: true, plugins: [refusingOnce] });
  const many = Array.from({ length: 400 }, (_, i) => ({ id: `book-${i}`, data: { title: `Book ${i}` } }));
  await e.putMany('main', 'books', many);
  await e.commit('main');
  const gate = await side(url).connect();
  held.push(gate);
  await gate.query('begin');
  await gate.query('select pg_advisory_xact_lock($1)', [SCAN_GATE]);
  const { job } = await e.migrate('main', ADD_PAGES, { wait: false });
  const waiting = `select from pg_locks where locktype = 'advisory' and objid = $1 and not granted`;
  await until('the job waits at the gate', async () => (await q(waiting, [SCAN_GATE], url)).length > 0);
  // more rows written meanwhile than a switch replays: they are replayed in a drain of their own, then refused once
  const edited = many.slice(0, 300).map((r) => ({ id: r.id, data: { title: `${r.data.title}, revised` } }));
  await e.putMany('main', 'books', edited);
  await e.put('main', 'books', 'book-300', { title: 'refused once' });
  await e.remove('main', 'books', 'book-301'); // replayed first in the group: a fact noted before the refusal
  await gate.query('commit');
  gate.release();
  held.pop();
  const ended = await e.waitJob(job!);
  assert.equal(ended.state, 'done');
  assert.equal(refusals, 2, 'the replay group was shown twice: refused, then replayed');
  const twice = await q(
    `select u.uid, count(*)::int as n
     from facts_log f, jsonb_array_elements_text(f.fact->'uids') u(uid)
     where f.job = $1 and f.fact->>'kind' = 'rows' and jsonb_typeof(f.fact->'uids') = 'array'
     group by 1
     having count(*) > 1`,
    [job],
    url,
  );
  assert.deepEqual(twice, [], 'no row recorded twice by the job');
  assert.deepEqual(await auditInvariants(url), []);
});

// The audit module's journal. A handle's journal as the DSL's `audited` shows it:
// '<op>[ <job kind> <phase>] <by>', oldest first, read two events a page.
async function journal(handle: { audit: AuditApi | AuditAdmin }, f: LogFilter & { project?: number } = {}) {
  const items: AuditEvent[] = [];
  let next: string | undefined;
  do {
    const page = await handle.audit.log({ ...f, after: next, limit: 2 });
    items.push(...page.items);
    next = page.next;
  } while (next);
  const phase = (i: (typeof items)[0]) => (i.op === 'job' ? [i.detail!.kind, i.detail!.phase] : []);
  return items.reverse().map((i) => [i.op, ...phase(i), typeof i.by === 'string' ? i.by : i.by.id].join(' '));
}
const refusedAs = (code: string) => (e: EngineError) => e.code === code;
const [alice, bob, cara, dan] = ['alice', 'bob', 'cara', 'dan'].map((id) => ({ actor: { id } }));

void test('module setup and levels: init adds its tables; an engine without it is refused there; a level change is an event', async () => {
  const { e, url } = await audited('setup', module({ level: 'changes' }));
  const without = create(url, PLUGINS, { worker: false });
  opened.push(without);
  await assert.rejects(without.projects(), refusedAs('unsupported'), 'the audit tables are not this engine’s');
  await assert.rejects(e.audit.setLevel('loud' as Level), refusedAs('invalid_data'));
  const asAlice = e.with({ ...alice, request: 'quiet-please' });
  await asAlice.audit.setLevel('off');
  await asAlice.audit.setLevel('off'); // replayed: one event
  await e.with(bob).put('main', 'books', 'war-and-peace', { title: 'War and Peace, 1869' });
  await e.with(bob).commit('main');
  await e.with(cara).audit.setLevel('admin');
  await e.with(bob).put('main', 'books', 'war-and-peace', { title: 'War and Peace, 1873' });
  await e.with(bob).commit('main');
  await e.with(dan).pin((await e.revisions('main')).items[0].rev, 'stable');
  assert.equal(await e.audit.level(), 'admin');
  assert.deepEqual(await journal(e), [
    'createTable unknown',
    'commit unknown',
    'audit.setLevel alice',
    'audit.setLevel cara',
    'pin dan',
  ]);
  const changes = (await e.audit.log({ op: 'audit.setLevel' })).items.map((i) => i.detail);
  assert.deepEqual(changes, [
    { from: 'off', to: 'admin' },
    { from: 'changes', to: 'off' },
  ]);
});

void test('a replayed level change keeps the level a later change set', async () => {
  const { e } = await audited('level_replay', module({ level: 'changes' }));
  const quiet = e.with({ ...alice, request: 'go-admin' });
  await quiet.audit.setLevel('admin');
  await e.with(bob).audit.setLevel('edits');
  await quiet.audit.setLevel('admin'); // replayed: the stored result, nothing done
  assert.equal(await e.audit.level(), 'edits');
  const changes = (await e.audit.log({ op: 'audit.setLevel' })).items.map((i) => i.detail);
  assert.deepEqual(changes, [
    { from: 'admin', to: 'edits' },
    { from: 'changes', to: 'admin' },
  ]);
});

// A merge queues no job here (an index is built where its schema was written, a merged migration is replayed in the
// merge): a project made with two indexed tables queues two.
void test('several jobs of one call: one event of the call, a queued event per job, each by its caller; a replay adds none', async () => {
  const { e, url } = await audited('call_jobs', module({ level: 'changes' }), { worker: true });
  const indexed = (field: string) => ({ ...obj({ [field]: str }), 'x-indexes': [{ fields: [[field]] }] });
  const seed = { tables: { authors: indexed('name'), shelves: indexed('label') } };
  const creator = e.with({ ...alice, request: 'make-catalog' });
  assert.deepEqual(await creator.createProject('catalog', seed), await creator.createProject('catalog', seed));
  const catalog = await e.project('catalog');
  await until('the index builds ended', async () => !(await catalog.jobs('main')).items.length);
  assert.deepEqual(await journal(catalog), ['createProject alice', 'job index queued alice', 'job index queued alice']);
  for (const { job } of (await catalog.audit.log({ op: 'job' })).items)
    assert.deepEqual(
      await journal(catalog, { job }),
      ['job index queued alice'],
      'a job’s journal names its requester',
    );
  assert.deepEqual(await journalInvariants(url, 'changes'), []);
});

void test('cancel: a queued job cancelled by another actor, a running one when its clean ends; a refused migration fails once', async () => {
  const { e, url } = await audited('cancel', module({ level: 'changes' }), { worker: true, plugins: [refusingOnce] });
  await e.fork('side', { branch: 'main', at: 'head' });
  const gate = await side(url).connect();
  held.push(gate);
  await gate.query('begin');
  await gate.query('select pg_advisory_xact_lock($1)', [SCAN_GATE]);
  const { job: running } = await e.with(alice).migrate('main', ADD_PAGES, { wait: false });
  const waiting = `select from pg_locks where locktype = 'advisory' and objid = $1 and not granted`;
  await until('the job waits at the gate', async () => (await q(waiting, [SCAN_GATE], url)).length > 0);
  const { job: queued } = await e.with(alice).migrate('side', ADD_PAGES, { wait: false }); // behind it: the worker is busy
  await e.with(bob).cancelJob(queued!);
  const cancelling = e.with(bob).cancelJob(running!); // waits for the step that holds the job's row
  await gate.query('commit');
  gate.release();
  held.pop();
  await cancelling;
  await assert.rejects(e.waitJob(running!), refusedAs('cancelled'));
  assert.deepEqual(await journal(e, { job: running }), [
    'job migrate queued alice',
    'cancelJob bob',
    'job migrate cancelled alice',
  ]);
  assert.deepEqual(await journal(e, { job: queued }), ['job migrate queued alice', 'cancelJob bob']);
  const toNumber: Op[] = [{ table: 'books', op: 'cast', path: ['title'], to: 'number' } as Op];
  await assert.rejects(e.with(cara).migrate('main', toNumber), refusedAs('cast_failed'));
  assert.deepEqual(await journal(e, { actor: 'cara' }), [
    'migrate cara',
    'job migrate queued cara',
    'job migrate failed cara',
  ]);
  assert.deepEqual(await journalInvariants(url, 'changes'), []);
});

void test('scope: a squash lists the revisions it removed, not one pinned while it waited; a purged project’s journal by its number', async () => {
  const { e, url } = await audited('scope', module({ level: 'changes' }));
  await e.with(alice).createProject('shop');
  const shop = (await e.project('shop')).with(bob);
  await shop.createTable('main', 'teas', obj({ price: num }));
  for (const price of [1, 2, 3, 4]) {
    await shop.put('main', 'teas', 'green', { price });
    await shop.commit('main');
  }
  const shopNumber = (await shop.audit.log({ op: 'createProject' })).items[0].detail!.project as number;
  const revs = async () => (await shop.revisions('main')).items.map((r) => r.rev);
  const before = await revs();
  const { job } = await shop.squash('main', { before: before[0], wait: false }); // queued: no worker here
  // The squash's deciding step waits for the project's lock (class 22) after it chose what to remove; meanwhile one of
  // those revisions is pinned.
  const gate = await side(url).connect();
  held.push(gate);
  await gate.query('begin');
  await gate.query('select pg_advisory_xact_lock(22, $1)', [shopNumber]);
  opened.push(create(url, PLUGINS, { audit: module() })); // its worker runs the squash
  const waiting = `select from pg_locks where locktype = 'advisory' and classid = 22 and objid = $1 and not granted`;
  await until('the squash waits for the project', async () => (await q(waiting, [shopNumber], url)).length > 0);
  await gate.query(`update rev set pin = 'kept' where seq = $1`, [before[2]]);
  await gate.query('commit');
  gate.release();
  held.pop();
  const { removed } = (await shop.waitJob(job!)).result as { removed: string[] };
  const after = await revs();
  const lost = before.filter((r) => !after.includes(r)).reverse(); // oldest first
  assert.ok(removed.length && !removed.includes(before[2]));
  const [squashed] = (await shop.audit.log({ op: 'squash' })).items;
  assert.deepEqual([squashed.by, squashed.detail!.removed], [{ id: 'bob' }, lost]);
  await e.with(alice).deleteProject('shop');
  await e.with(alice).purgeProject('shop');
  assert.deepEqual((await journal(e, { project: shopNumber })).slice(-3), [
    'squash bob',
    'deleteProject alice',
    'purgeProject alice',
  ]);
  assert.deepEqual(await journal(e, { op: 'purgeProject' }), [], 'not the root project’s');
  assert.deepEqual(await journalInvariants(url, 'changes'), []);
});

void test('erase: every event of an erased actor reads erased; the erase is an event without the id', async () => {
  const { e, url } = await audited('erase', module({ level: 'changes' }));
  await e.with(alice).put('main', 'books', 'war-and-peace', { title: 'War and Peace, 1869' });
  await e.with(alice).commit('main', { message: 'first edition' });
  await e.with(alice).pin((await e.revisions('main')).items[0].rev, 'first-edition');
  assert.deepEqual(await e.with(dan).audit.eraseActor('alice'), { records: 2 });
  assert.deepEqual(await journal(e), [
    'createTable unknown',
    'commit unknown',
    'commit erased',
    'pin erased',
    'audit.eraseActor dan',
  ]);
  assert.deepEqual((await e.audit.log({ op: 'audit.eraseActor' })).items[0].detail, { records: 2 });
  const kept = `select from audit_actor where ext = 'alice' union all select from audit_event where detail::text like '%alice%'`;
  assert.deepEqual(await q(kept, [], url), [], 'A6: the id is nowhere');
  assert.deepEqual(await journalInvariants(url, 'changes'), []);
});

// Who wrote each row (level `edits`), and how long that is kept. A row's writer as the tests show it: the
// actor's id, 'unknown', 'system', or 'none' (no edit found).
const writerOf = async (handle: { audit: AuditApi }, at: At, id: string) => {
  const blamed = await handle.audit.blame(at, 'books', id);
  const by = blamed?.writer?.by;
  return by === undefined ? 'none' : typeof by === 'string' ? by : by.id;
};

// Two forks edit one inherited row. Two edits at one instant are forged through the side connection (the engine cannot
// place two writes there): a copy of one branch's edit under its sibling, and a copy of an inherited row's under the fork.
void test('the join: siblings show their own writers; an edit of another branch at that instant is not theirs', async () => {
  const { e, url } = await audited('siblings', module({ level: 'edits' }));
  await e.with(alice).put('main', 'books', 'war-and-peace', { title: 'War and Peace, 1869' });
  await e.commit('main');
  await e.fork('left', { branch: 'main', at: 'head' });
  await e.fork('right', { branch: 'main', at: 'head' });
  await e.with(bob).put('left', 'books', 'anna-karenina', { title: 'Anna Karenina, left' });
  await e.with(cara).put('right', 'books', 'anna-karenina', { title: 'Anna Karenina, right' });
  const writers = async () =>
    Promise.all(
      ['main', 'left', 'right'].flatMap((branch) =>
        ['war-and-peace', 'anna-karenina'].map((id) => writerOf(e, { branch, at: 'draft' }, id)),
      ),
    );
  const expected = ['alice', 'unknown', 'alice', 'bob', 'alice', 'cara'];
  assert.deepEqual(await writers(), expected);
  await q(`insert into audit_actor (ext) values ('mallory')`, [], url);
  const forge = `insert into audit_edit (project, branch, actor, op, at, tbl, uids, n)
    select project, (select id from branch where name = $2), (select n from audit_actor where ext = 'mallory'), op, at,
      tbl, uids, n
    from audit_edit where actor = (select n from audit_actor where ext = $1)`;
  await q(forge, ['bob', 'right'], url); // at Bob's instant, under the sibling
  await q(forge, ['alice', 'left'], url); // at Alice's instant on main, under the fork
  const tableWide = `insert into audit_edit (project, branch, actor, op, at, tbl, n)
    select project, branch, (select n from audit_actor where ext = 'mallory'), op, at, tbl, 100
    from audit_edit where actor = (select n from audit_actor where ext = 'cara')`;
  await q(tableWide, [], url); // at Cara's instant on her branch: an edit of the row comes first
  assert.deepEqual(await writers(), expected, 'the forged edits are never the writer');
});

void test('level change: rows written below edits have no writer, their editor is unknown; each change is an event', async () => {
  const { e } = await audited('level_change', module({ level: 'edits' }));
  await e.with(alice).put('main', 'books', 'war-and-peace', { title: 'War and Peace, 1869' });
  await e.with(dan).audit.setLevel('changes');
  await e.with(bob).put('main', 'books', 'anna-karenina', { title: 'Anna Karenina, 1878' });
  await e.with(dan).audit.setLevel('edits');
  await e.with(cara).put('main', 'books', 'the-idiot', { title: 'The Idiot' });
  const writers = ['war-and-peace', 'anna-karenina', 'the-idiot'].map((id) => writerOf(e, draft, id));
  assert.deepEqual(await Promise.all(writers), ['alice', 'none', 'cara']);
  const editors = (await e.audit.editors(draft)).items.map(
    (i) => `${typeof i.by === 'string' ? i.by : i.by.id} ${i.rows}`,
  );
  assert.deepEqual(editors, ['alice 1', 'cara 1', 'unknown 1'], 'the Draft against Head, most rows first');
  const many = Array.from({ length: 10_000 }, (_, i) => ({ id: `book-${i}`, data: { title: `Book ${i}` } }));
  for (let i = 0; i < many.length; i += 2000) await e.with(cara).putMany('main', 'books', many.slice(i, i + 2000));
  const capped = await e.audit.editors(draft);
  assert.deepEqual(
    [capped.items.reduce((n, i) => n + i.rows, 0), capped.more],
    [10_000, true],
    'the first 10,000 rows',
  );
  assert.deepEqual(await journal(e, { op: 'audit.setLevel' }), ['audit.setLevel dan', 'audit.setLevel dan']);
});

void test('history: each version of a row with its writer and its revision, a page at a time; a removal by its caller', async () => {
  const { e } = await audited('history', module({ level: 'edits' }));
  await e.with(alice).put('main', 'books', 'war-and-peace', { title: 'War and Peace, 1869' });
  await e.with(alice).commit('main', { message: 'first edition' });
  await e.with(bob).put('main', 'books', 'war-and-peace', { title: 'War and Peace, 1873' });
  await e.with(cara).commit('main');
  await e.with(dan).put('main', 'books', 'war-and-peace', { title: 'War and Peace, revised' });
  const entries: string[] = [];
  let after: string | undefined;
  do {
    const page = await e.audit.history(draft, 'books', 'war-and-peace', {
      after,
      limit: 2,
    });
    const by = (who: By | undefined) => (who === undefined ? 'none' : typeof who === 'string' ? who : who.id);
    for (const { kind, writer, revision: r } of page.items)
      entries.push(`${kind} ${by(writer?.by)}${r ? ` / by ${by(r.by)}${r.message ? `: ${r.message}` : ''}` : ''}`);
    after = page.next;
  } while (after);
  assert.deepEqual(entries, [
    'changed dan',
    'changed bob / by cara',
    'changed alice / by alice: first edition',
    'added unknown / by unknown', // the setup's, without an actor
  ]);
  await e.with(bob).remove('main', 'books', 'war-and-peace');
  const [removal] = (await e.audit.history(draft, 'books', 'war-and-peace', {})).items;
  assert.deepEqual([removal.kind, removal.writer?.by], ['removed', { id: 'bob' }], 'a removal by its caller');
});

void test('history: a wider options object pages the row it names, whatever else the object holds', async () => {
  const { e } = await audited('history_options', module({ level: 'edits' }));
  await e.with(alice).put('main', 'books', 'war-and-peace', { title: 'War and Peace, 1869' });
  const paging = { limit: 10, table: 'authors', id: 'anna-karenina' };
  const page = await e.audit.history(draft, 'books', 'war-and-peace', paging);
  assert.deepEqual(
    page.items.map((i) => i.kind),
    ['changed', 'added'],
  );
  assert.deepEqual(page.items[0].writer?.by, { id: 'alice' });
});

// A commit queues the cut at most hourly; `cut()` runs one step. An edit's or event's age, and an edit of a whole table
// (as an apply's), are forged through the side connection.
void test('the cut: edits out of the window go into daily digests, a purged project’s all; then events out of theirs', async () => {
  const { e, url } = await audited('cut', module({ level: 'edits' }));
  await e.with(alice).createProject('shop');
  const shop = (await e.project('shop')).with(alice);
  await shop.createTable('main', 'teas', obj({ price: num }));
  await shop.put('main', 'teas', 'green', { price: 5 });
  await e.with(bob).put('main', 'books', 'war-and-peace', { title: 'War and Peace, 1869' });
  await e.with(bob).commit('main');
  await e.with(bob).put('main', 'books', 'anna-karenina', { title: 'Anna Karenina, 1878' });
  await e.with(bob).commit('main');
  const queued = await q(`select args from job where kind = 'owner'`, [], url);
  assert.deepEqual(
    queued.map((j) => j.args),
    [{ owner: 'audit', step: 'cut' }],
    'two commits, one cut queued',
  );
  const age = `update audit_edit set at = at - $2::interval where op = 'put' and n = 1 and actor = (select n from audit_actor where ext = $1)
    and at = (select min(at) from audit_edit where op = 'put' and actor = (select n from audit_actor where ext = $1))`;
  await q(age, ['bob', '2 days'], url); // war-and-peace's
  await q(age, ['alice', '20 hours'], url);
  const tableWide = `insert into audit_edit (project, branch, op, at, tbl, n)
    select project, branch, 'apply', at - interval '3 days', tbl, 40 from audit_edit where op = 'putMany'`;
  await q(tableWide, [], url); // by no actor
  assert.deepEqual(await e.audit.keep(), { events: null, edits: '90d' }, 'the defaults');
  await e.audit.setKeep({ edits: '1d' });
  assert.deepEqual(await e.audit.keep(), { events: null, edits: '1d' });
  assert.deepEqual(await e.with(dan).audit.cut(), { done: true });
  assert.deepEqual(await journal(e, { op: 'put', edits: true }), ['put bob'], 'war-and-peace’s is out of the window');
  assert.deepEqual(await journal(shop, { op: 'put', edits: true }), ['put alice'], 'within the window');
  const blamed = await e.audit.blame({ branch: 'main', at: 'head' }, 'books', 'war-and-peace');
  assert.deepEqual([blamed?.writer, blamed?.revision?.by], [undefined, { id: 'bob' }], 'no writer; the revision stays');
  const digests = (await e.audit.digests()).items;
  assert.deepEqual(
    digests.map(({ day: _, ...digest }) => digest),
    [
      { branch: 'main', by: { id: 'bob' }, table: 'books', calls: 1, rows: 1 },
      { branch: 'main', by: 'unknown', table: 'books', calls: 1, rows: 40 },
    ],
    'the cut edits, newest day first, counted in their digests',
  );
  const firstPage = await e.audit.digests({ limit: 1 });
  assert.deepEqual([...firstPage.items, ...(await e.audit.digests({ after: firstPage.next })).items], digests);
  assert.deepEqual((await e.audit.digests({ actor: 'bob' })).items, digests.slice(0, 1));
  const shopNumber = (await shop.audit.log({ op: 'createProject' })).items[0].detail!.project as number;
  opened.push(create(url, PLUGINS, { audit: module({ level: 'edits' }) })); // its worker runs the purge
  await e.deleteProject('shop');
  await e.purgeProject('shop');
  assert.deepEqual(await e.audit.cut(), { done: true });
  assert.deepEqual(
    await journal(e, { project: shopNumber, op: 'put', edits: true }),
    [],
    'a purged project’s edits go',
  );
  assert.deepEqual(await journal(e, { op: 'put', edits: true }), ['put bob']);
  assert.deepEqual((await journal(e, { op: 'audit.cut' })).length, 2);
  await assert.rejects(e.audit.setKeep({ edits: 'a week' }), refusedAs('invalid_data'));
  await e.audit.setKeep({ events: '1d' });
  assert.deepEqual(await e.audit.keep(), { events: '1d', edits: '1d' }, 'each window set on its own');
  await q(`update audit_event set at = at - interval '2 days' where op = 'commit'`, [], url);
  assert.deepEqual(await e.audit.cut(), { done: true });
  assert.deepEqual(await journal(e, { op: 'commit' }), [], 'events out of their window go');
  assert.deepEqual((await journal(e, { op: 'audit.cut' })).length, 3, 'the events window keeps the others');
  assert.deepEqual((await e.audit.digests()).items, [], 'and the digests of the days it cut');
});

// Same millisecond, a documented limit, forged through the side connection (the engine cannot place two writes there):
// Bob's Draft edit of a row, and its version, are stamped at the instant of Alice's committed edit. Head's version then
// shows Bob, the later edit, as its writer, and `editors` does not count the row: its `updatedAt` is the one at Head.
void test('same millisecond: a later edit at the instant of an earlier one is the writer of both; editors skips the row', async () => {
  const { e, url } = await audited('same_ms', module({ level: 'edits' }));
  const head = { branch: 'main', at: 'head' } as const;
  await e.with(alice).put('main', 'books', 'war-and-peace', { title: 'War and Peace, 1869' });
  await e.commit('main');
  await e.with(bob).put('main', 'books', 'war-and-peace', { title: 'War and Peace, 1873' });
  const writers = async () => [await writerOf(e, head, 'war-and-peace'), await writerOf(e, draft, 'war-and-peace')];
  assert.deepEqual(await writers(), ['alice', 'bob']);
  assert.deepEqual((await e.audit.editors(draft)).items, [{ by: { id: 'bob' }, rows: 1 }]);
  const editOf = (id: string) =>
    `select at from audit_edit where actor = (select n from audit_actor where ext = '${id}')`;
  await q(`update audit_edit set at = (${editOf('alice')}) where at = (${editOf('bob')})`, [], url);
  const versions = `select seq, updated from ver where id = 'war-and-peace' order by seq desc`;
  const [drafted, committed] = await q(versions, [], url);
  await q(
    'update ver set updated = $1 where id = $2 and seq = $3',
    [committed.updated, 'war-and-peace', drafted.seq],
    url,
  );
  assert.deepEqual(await writers(), ['bob', 'bob'], 'the later edit of that instant');
  assert.deepEqual((await e.audit.editors(draft)).items, [], 'stamped as the row at Head: not counted');
});

// A level change whose record fails is refused and keeps nothing: the level stays as it was. The failure is forged
// through the side connection: a trigger refuses the change's event.
void test('a level change whose event cannot be written keeps the level it had', async () => {
  const { e, url } = await audited('level_failed', module({ level: 'changes' }));
  await q(
    `create function refuse_level() returns trigger language plpgsql as $$ begin raise exception 'no level events'; end $$;
     create trigger refuse_level before insert on audit_event for each row when (new.op = 'audit.setLevel')
       execute function refuse_level()`,
    [],
    url,
  );
  await assert.rejects(e.with(alice).audit.setLevel('off'), /no level events/);
  assert.equal(await e.audit.level(), 'changes', 'the failed change keeps the level it had');
  await e.with(bob).put('main', 'books', 'war-and-peace', { title: 'War and Peace, 1869' });
  await e.with(bob).commit('main');
  assert.deepEqual(await journal(e, { op: 'commit' }), ['commit unknown', 'commit bob'], 'still recorded at changes');
});

// A level change that fails after a concurrent change committed leaves that change. The failure is forged as above,
// and delayed so that the other change commits first.
void test('a failed level change never undoes a concurrent change that committed', async () => {
  const { e, url } = await audited('level_concurrent', module({ level: 'changes' }));
  await q(
    `create function refuse_off() returns trigger language plpgsql as $$
       begin perform pg_sleep(1); raise exception 'no level off'; end $$;
     create trigger refuse_off before insert on audit_event for each row
       when (new.op = 'audit.setLevel' and new.detail->>'to' = 'off') execute function refuse_off()`,
    [],
    url,
  );
  const failing = assert.rejects(e.with(alice).audit.setLevel('off'), /no level off/);
  await new Promise((r) => setTimeout(r, 200));
  await e.with(bob).audit.setLevel('edits');
  await failing;
  assert.equal(await e.audit.level(), 'edits', 'the committed change stays');
});
