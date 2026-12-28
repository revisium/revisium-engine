// Regression and feature tests (counted apart): plugin-owned storage, the mechanism
// (cases 1–10). Two harness owners keep a library's side records: `notes` (what its hooks saw,
// three formats, an upkeep step, root methods) and `marks` (one table). Every case goes through the public API.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, test } from 'node:test';
import pg from 'pg';
import create, { EngineError, type Engine, type Hook, type Op, type Plugin } from '@revisium/engine';
import type { Q, Storage } from '../../src/plugins/authoring.ts';
import { closeAll, DB, engine, PLUGINS, q, SIDE, sleep, until } from '../harness/db.ts';
import { num, obj, str } from '../dsl/schema.ts';

const draft = { branch: 'main', at: 'draft' } as const;
const ADD_PAGES: Op[] = [{ table: 'books', op: 'add', path: ['pages'], schema: num, default: 0 }];
const opened: Engine[] = [];
// Each test's engines and side connections closed when it ends (else every test's stay open until the file ends).
afterEach(async () => {
  for (const e of opened.splice(0)) await e.close();
  await closeAll();
});

// Owner `notes`: its store notes what happened (`what`) to whom (`about`). Format 1 is its DDL; formats 2 and 3 add
// one upgrade step each.
const NOTES_UPGRADES: Record<number, string> = {
  1: 'alter table notes_seen add column size int',
  2: 'alter table notes_seen rename column size to bytes',
};
const notesStore = (c: Q) => ({
  async note(what: string, about: unknown) {
    await c.query('insert into notes_seen (what, about) values ($1, $2)', [what, JSON.stringify(about)]);
  },
  seen: async () => (await c.query('select what, about from notes_seen order by what, about')).rows,
  projectExists: async (id?: number) =>
    (await c.query('select from project where id = $1', [id ?? null])).rowCount === 1,
});
type Notes = ReturnType<typeof notesStore>;
let notesForgotten = 0; // calls of `storage.reset`
function notesAt(format: number, upgrades = NOTES_UPGRADES): Storage<Notes> {
  const steps = [1, 2].slice(0, format - 1).map((n) => NOTES_UPGRADES[n]);
  const notes: Storage<Notes> = {
    name: 'notes',
    format,
    ddl: ['create table notes_seen (what text not null, about jsonb)', ...steps].join('; '),
    upgrades,
    open: notesStore,
    jobs: {
      async tally(c, job) {
        await notesStore(c).note('tally', job.id);
        return (await notesStore(c).seen()).filter((n) => n.what === 'tally').length === 2; // done in its second step
      },
    },
    reset: () => notesForgotten++,
    switched: (c, job) => notesStore(c).note('switched', job.id),
    cleaned: (c, job) => notesStore(c).note('cleaned', job.id),
    // `projectRow`: the purge's step still sees the project row, so this runs in that step's transaction
    purged: async (c, gone) =>
      notesStore(c).note('purged', { ...gone, projectRow: await notesStore(c).projectExists(gone.project) }),
    admin: ({ query, call }) => ({
      notesSeen: () => query((own) => own(notes).seen()),
      addNote: (about: string) =>
        call(async (own) => {
          await own(notes).note('added', about);
          if (about === 'refused-note') throw new EngineError('invalid_data', 'the notes owner refuses it');
          return { notes: (await own(notes).seen()).length };
        }),
    }),
  };
  return notes;
}
const NOTES = notesAt(3);
const marksAt = (format: number, upgrades: Record<number, string> = {}, ddl = 'create table marks_given (mark text)') =>
  ({ name: 'marks', format, ddl, upgrades, open: (c: Q) => c }) as Storage;

// The notes plugin: `prepare` notes every row of `books` it is shown ('in job' inside a job); inside a job `before`
// refuses a row titled 'refused in a job'; `requestTally` queues its upkeep step.
const TALLY = { kind: 'owner', args: { owner: 'notes', step: 'tally' } };
const notesPlugin = (storage = NOTES): Plugin => ({
  keyword: 'x-notes',
  storage,
  async prepare(ctx, e) {
    if (e.kind !== 'rows' || e.table !== 'books') return;
    for (const r of e.rows) await ctx.own(storage).note(ctx.job ? 'in job' : 'written', r.id);
  },
  async before(ctx, e) {
    const refused = e.kind === 'rows' && ctx.job ? e.rows.filter((r: any) => r.data.title === 'refused in a job') : [];
    const subjects = refused.map((r) => ({ table: 'books', id: r.id }));
    if (refused.length) throw new EngineError('invalid_data', 'the notes owner refuses it in a job', subjects);
  },
  api: ({ write }) => ({
    requestTally: (branch: string) => write(branch, async (ctx) => ({ job: await ctx.enqueue(TALLY) })),
  }),
});
const marksPlugin = (storage: Storage): Plugin => ({ keyword: 'x-marks', storage });

type Library = Engine & Record<string, (...a: any[]) => Promise<any>>;
// An engine of the library over `url` (its database made by the harness first) with these owners.
async function library(url: string, owners: Plugin[], o: { worker?: boolean; admit?: Hook } = {}): Promise<Library> {
  await engine(url, { worker: false });
  const e = create(url, [...PLUGINS, ...owners], { worker: false, ...o }) as unknown as Library;
  opened.push(e);
  return e;
}
const one = async (url: string, text: string, values: unknown[] = []) => (await q(text, values, url))[0];
const STAMPS = `select string_agg(owner || ' ' || version, ', ' order by owner) as s from format where owner not in ('engine', 'files')`; // the harness owners'
const stampsOf = async (url: string) => (await one(url, STAMPS)).s;
const COLUMNS = `select string_agg(column_name, ' ' order by ordinal_position) as s from information_schema.columns
  where table_schema = current_schema() and table_name = 'notes_seen'`;
const notesColumns = async (url: string) => (await one(url, COLUMNS)).s;
const notesIn = (url: string) => q('select what, about from notes_seen order by what, about', [], url);
const jobRow = (url: string, id: string) => one(url, 'select state, tries from job where id = $1', [id]);

void test('case 1: init makes and stamps every owner; a second init and a second engine change nothing', async () => {
  const url = `${DB}_owners_init`;
  const first = await library(url, [notesPlugin(), marksPlugin(marksAt(1))]);
  await first.init();
  assert.equal(await stampsOf(url), 'marks 1, notes 3');
  await first.createTable('main', 'books', obj({ title: str }));
  await first.put('main', 'books', 'war-and-peace', { title: 'War and Peace' });
  await first.init();
  await (await library(url, [notesPlugin(), marksPlugin(marksAt(1))])).init();
  assert.deepEqual(await notesIn(url), [{ what: 'written', about: 'war-and-peace' }]);
  assert.equal(await notesColumns(url), 'what about bytes');
});

void test('case 2: an upgrade runs each step once, in order; a failing step rolls back every owner, stamps too', async () => {
  const url = `${DB}_owners_upgrade`;
  await (await library(url, [notesPlugin(notesAt(1)), marksPlugin(marksAt(1))])).init();
  const failing = await library(url, [notesPlugin(notesAt(3)), marksPlugin(marksAt(2, { 1: 'select 1 / 0' }))]);
  await assert.rejects(failing.init(), /division by zero/);
  assert.equal(await notesColumns(url), 'what about', "notes' finished upgrade rolled back");
  assert.equal(await stampsOf(url), 'marks 1, notes 1');
  await (await library(url, [notesPlugin(notesAt(3)), marksPlugin(marksAt(1))])).init();
  await (await library(url, [notesPlugin(notesAt(3)), marksPlugin(marksAt(1))])).init(); // nothing left to run
  assert.equal(await notesColumns(url), 'what about bytes');
  assert.equal(await stampsOf(url), 'marks 1, notes 3');
});

void test('case 3: a higher stamp, a missing step, an unknown owner, an earlier engine format are refused before anything runs; shared names fail create', async () => {
  const url = `${DB}_owners_refused`;
  await (await library(url, [notesPlugin(notesAt(2))])).init();
  const refused = async (owners: Plugin[], message: RegExp) => {
    await assert.rejects((await library(url, owners)).init(), { code: 'unsupported', message });
    assert.equal(await stampsOf(url), 'notes 2');
  };
  const marksNeverRun = marksPlugin(marksAt(1, {}, 'select 1 / 0')); // listed first: checked, not run
  await refused([marksNeverRun, notesPlugin(notesAt(1))], /owner notes is in format 2; this engine reads format 1/);
  await refused([notesPlugin(notesAt(3, { 1: NOTES_UPGRADES[1] }))], /owner notes has no upgrade step from format 2/);
  await refused([], /tables of owner notes, which this engine was created without/);
  await q(`update format set version = 4 where owner = 'engine'`, [], url); // format 4: files' holds in the core
  const format4 = { code: 'unsupported', message: /storage format 4; this engine reads format/ };
  await assert.rejects((await library(url, [notesPlugin(notesAt(2))])).init(), format4);
  await q('drop table format; create table format (version int not null); insert into format values (2)', [], url);
  const earlier = { code: 'unsupported', message: /storage format 2; this engine reads format/ };
  await assert.rejects((await library(url, [notesPlugin(notesAt(2))])).init(), earlier);
  assert.deepEqual(await one(url, 'select * from format'), { version: 2 }, 'the earlier format stays');
  for (const clash of [notesPlugin(), marksPlugin({ ...marksAt(1), name: 'engine' })])
    assert.throws(() => create(url, [...PLUGINS, notesPlugin(), clash]), {
      code: 'unsupported',
      message: /share a name/,
    });
});

void test('case 4: an engine whose formats differ refuses every call and takes no job; a step of an owner it lacks is retried, other jobs run', async () => {
  const url = `${DB}_owners_first_use`;
  const withNotes = await library(url, [notesPlugin()]);
  await withNotes.init();
  await withNotes.createTable('main', 'books', obj({ title: str }));
  const { job: tally } = await withNotes.requestTally('main');
  const withoutNotes = await library(url, [], { worker: true });
  await assert.rejects(withoutNotes.tables(draft), { code: 'unsupported', message: /not this engine's/ });
  await sleep(1000);
  assert.deepEqual(await jobRow(url, tally), { state: 'new', tries: 0 }, 'its worker took no job');
  await q(`delete from format where owner = 'notes'; drop table notes_seen`, [], url); // the owner removed by the operator
  await until('the worker met the step', async () => (await jobRow(url, tally)).tries > 0);
  const { job: migration } = await withoutNotes.migrate('main', ADD_PAGES, { wait: false });
  await until('the worker goes on', async () => (await jobRow(url, migration!)).state === 'done');
  assert.notEqual((await jobRow(url, tally)).state, 'done', 'the step is retried, never run');
});

void test("case 5: a hook's own statement is rolled back with a refused call and with a job's replay savepoint", async () => {
  const url = `${DB}_owners_rollback`;
  const e = await library(url, [notesPlugin()], { worker: true });
  await e.init();
  await e.createTable('main', 'books', obj({ title: str }));
  await assert.rejects(e.put('main', 'books', 'untitled', { title: 1 }), { code: 'invalid_data' }); // after `prepare`
  assert.deepEqual(await notesIn(url), [], "the refused call's note is rolled back");
  const many = Array.from({ length: 6000 }, (_, i) => ({ id: `book-${i}`, data: { title: `Book ${i}` } }));
  for (let i = 0; i < many.length; i += 2000) await e.putMany('main', 'books', many.slice(i, i + 2000));
  const { job } = await e.migrate('main', ADD_PAGES, { wait: false, dry: true });
  await until(
    'the first page is scanned',
    async () => (await one(url, 'select cursor from job where id = $1', [job])).cursor,
  );
  await e.put('main', 'books', 'anna-karenina', { title: 'refused in a job' }); // replayed at G, refused there
  const preview = (await e.waitJob(job!)) as { result: { failing: object[] } };
  assert.deepEqual(preview.result.failing, [{ table: 'books', id: 'anna-karenina' }], 'replayed and refused');
  const notes = await notesIn(url);
  const ofAnna = notes.filter((n) => n.about === 'anna-karenina');
  assert.deepEqual(ofAnna, [{ what: 'written', about: 'anna-karenina' }], "the replay's note is rolled back");
  assert.deepEqual(
    notes.filter((n) => n.what === 'cleaned'),
    [{ what: 'cleaned', about: job }],
  );
});

void test("case 6: an owner's step runs under the worker in the upkeep lane, unlisted, and ends done", async () => {
  const url = `${DB}_owners_step`;
  const e = await library(url, [notesPlugin()]);
  await e.init();
  await e.createTable('main', 'books', obj({ title: str }));
  const { job: migration } = await e.migrate('main', ADD_PAGES, { wait: false });
  await q(`update job set retry_at = now() + interval '1 hour' where id = $1`, [migration], url); // the Draft lane is held
  const { job } = await e.requestTally('main');
  await library(url, [notesPlugin()], { worker: true });
  await until('the step is done', async () => (await jobRow(url, job)).state === 'done');
  const tallied = { what: 'tally', about: job };
  assert.deepEqual(await notesIn(url), [tallied, tallied]);
  assert.deepEqual(
    (await e.jobs('main')).items.map((j) => j.job),
    [migration],
  );
});

void test("cases 7, 9: an owner's root methods: `call` is admitted, one transaction, replayed; `query` is a read; none on a project; reset", async () => {
  const url = `${DB}_owners_admin`;
  const admit: Hook = (c) => c.args[0] !== 'forbidden-note';
  const e = await library(url, [notesPlugin()], { admit });
  await e.init();
  await assert.rejects(e.addNote('forbidden-note'), { code: 'forbidden' });
  await assert.rejects(e.addNote('refused-note'), { code: 'invalid_data' });
  const firstNote = e.with({ request: 'first-note' }) as Library;
  assert.deepEqual(await firstNote.addNote('first'), { notes: 1 });
  await e.addNote('second');
  assert.deepEqual(await firstNote.addNote('first'), { notes: 1 }, 'replayed');
  const [first, second] = [
    { what: 'added', about: 'first' },
    { what: 'added', about: 'second' },
  ];
  assert.deepEqual(await e.notesSeen(), [first, second]);
  await assert.rejects((e.with({ request: 'a-read' }) as Library).notesSeen(), { code: 'unsupported' });
  await e.createProject('shop');
  const shop = (await e.project('shop')) as unknown as Record<string, unknown>;
  assert.deepEqual([shop.notesSeen, shop.addNote], [undefined, undefined]);
  const forgotten = notesForgotten;
  await e.reset(); // case 9: the tables made again, empty, stamped; the owner told
  assert.deepEqual([await e.notesSeen(), await stampsOf(url), notesForgotten], [[], 'notes 3', forgotten + 1]);
});

void test('case 8: purged, switched and cleaned are called once each, with the ids, in the deciding transaction', async () => {
  const url = `${DB}_owners_lifecycle`;
  const e = await library(url, [notesPlugin()], { worker: true });
  await e.init();
  await e.createProject('shop', { tables: { books: obj({ title: str }) } });
  const shop = await e.project('shop');
  const { job: dry } = await shop.migrate('main', ADD_PAGES, { dry: true });
  const { job: real } = await shop.migrate('main', ADD_PAGES);
  await shop.fork('draft-work', { branch: 'main', at: 'head' });
  const { project, main, work } = await one(
    url,
    `select p.id as project, min(b.id) as main, max(b.id) as work from project p join branch b on b.project = p.id
     where p.name = 'shop' group by p.id`,
  );
  await shop.deleteBranch('draft-work');
  await shop.purgeBranch('draft-work');
  await e.deleteProject('shop');
  await e.purgeProject('shop');
  assert.deepEqual(await notesIn(url), [
    { what: 'cleaned', about: dry },
    { what: 'purged', about: { branches: [work], projectRow: false } },
    { what: 'purged', about: { branches: [main], project, projectRow: true } },
    { what: 'switched', about: real },
  ]);
});

// The table gate over an owner package (tools/sql-gate.ts with the core's schema and owner marks') and the
// catalog invariant: the core's objects are the same with and without owners.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const CORE_TABLES = [
  'src/engine/versioning/branches/store/tables.sql',
  'src/engine/versioning/versions/store/tables.sql',
  'src/engine/foundation/db/store/schema.sql',
  'src/engine/versioning/calls/store/tables.sql',
  'src/engine/operations/retention/store/tables.sql',
];
function gatePasses(files: Record<string, string>): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'owner-gate-'));
  const own = {
    'store/schema.sql': 'create table notes_seen (what text);',
    'marks.sql': 'create table marks_given (m text);',
  };
  for (const [name, text] of Object.entries({ ...own, ...files })) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const tables = [...CORE_TABLES.map((f) => join(ROOT, f)), join(dir, 'marks.sql')];
  const tsx = join(ROOT, 'node_modules/.bin/tsx');
  return spawnSync(tsx, ['tools/sql-gate.ts', dir, ...tables], { cwd: ROOT }).status === 0;
}
const GATE: [string, Record<string, string>, boolean][] = [
  ['own tables and the contract', { 'store/notes.ts': "c.query('select what from notes_seen, ver, job')" }, true],
  ["another owner's table", { 'store/notes.ts': "c.query('select m from marks_given')" }, false],
  ['a core table outside the contract', { 'store/notes.ts': "c.query('select draft from touch')" }, false],
  ['an upgrade step naming one', { 'store/upgrades.ts': "const up = { 1: 'alter table touch add x int' };" }, false],
];
// The engine schema's relations, functions and triggers as `kind name table`.
const CATALOG = `select c.relkind::text || ' ' || c.relname || ' ' || coalesce(t.relname, '') as o from pg_class c
    left join pg_index i on i.indexrelid = c.oid left join pg_class t on t.oid = i.indrelid
    where c.relnamespace = current_schema()::regnamespace
  union all select 'f ' || proname from pg_proc where pronamespace = current_schema()::regnamespace
  union all select 't ' || tgname || ' ' || c.relname from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where not tgisinternal and c.relnamespace = current_schema()::regnamespace`;
const catalog = async (url: string) => (await q(CATALOG, [], url)).map((r) => r.o as string).sort();
function ownersObject(o: string) {
  const [, ...names] = o.split(' ');
  return names.every((n) => !n || /^(notes|marks)_/.test(n));
}
const coreDiffers = (withOwners: string[], without: string[]) =>
  String(withOwners.filter((o) => !ownersObject(o))) !== String(without);

void test('case 10: the gate refuses foreign table names; the catalog invariant refuses DDL on a core table', async () => {
  for (const [why, files, passes] of GATE) assert.equal(gatePasses(files), passes, why);
  const without = `${DB}_owners_catalog_core`;
  await (await engine(without, { worker: false })).tables(draft);
  const clean = `${DB}_owners_catalog`;
  await (await library(clean, [notesPlugin(), marksPlugin(marksAt(1))])).init();
  assert.ok(!coreDiffers(await catalog(clean), await catalog(without)));
  const onVer = `${DB}_owners_catalog_ver`;
  const indexOnVer = 'create table marks_given (mark text); create index marks_by_tbl on ver (tbl)';
  await (await library(onVer, [marksPlugin(marksAt(1, {}, indexOnVer))])).init();
  assert.ok(coreDiffers(await catalog(onVer), await catalog(without)), 'an index on ver');
});

// The first-use check around `init`. A check that read the stamps before init's commit refuses its own call only;
// a call made after init returns reads the stamps init wrote. The marks owner's DDL takes `format` exclusively and then
// waits for a side lock, so init stays open while a call's check (its snapshot taken) waits for `format` behind it.
// Init's own stamp read holds `format` too, in a shared mode a check passes: the wait is for the exclusive mode. The
// side lock is released on any outcome, so a failed wait does not leave init open and the engine's close waiting.
void test('first use around init: a check read before the commit refuses only its call; a call after init passes', async () => {
  const [url, sideUrl] = [`${DB}_owners_init_race`, `${SIDE}_owners_init_race`];
  const holdsFormat = 'create table marks_given (mark text); lock table format; select pg_advisory_xact_lock(7731)';
  const e = await library(url, [marksPlugin(marksAt(1, {}, holdsFormat))]);
  // Direct: through a transaction-mode pooler this session lock stays on a server process the engine's init may get.
  const side = new pg.Client(sideUrl);
  await side.connect();
  await side.query('select pg_advisory_lock(7731)');
  const locks = (granted: boolean, mode = '%') =>
    q(
      `select from pg_locks where relation = 'revisium.format'::regclass and granted = $1 and mode like $2`,
      [granted, mode],
      sideUrl,
    );
  const initialised = e.init();
  let early: Promise<unknown>;
  try {
    await until('init holds format exclusively', async () => (await locks(true, 'AccessExclusiveLock')).length);
    early = e.tables(draft).catch((refusal: unknown) => refusal);
    await until("the call's check waits for format", async () => (await locks(false)).length);
  } finally {
    await side.query('select pg_advisory_unlock(7731)');
    await side.end();
  }
  await initialised;
  assert.ok(Array.isArray(await e.tables(draft)), 'a call after init passes');
  assert.match(String(await early), /not this engine's/, 'the early check refuses its call');
});

// A plugin that queues a job of a kind the engine has no handler for.
const strayPlugin: Plugin = {
  keyword: 'x-stray',
  api: ({ write }) => ({
    requestStray: (branch: string) =>
      write(branch, async (ctx) => ({ job: await ctx.enqueue({ kind: 'no-such-kind' }) })),
  }),
};

void test('a job of a kind no handler runs fails after its tries, and the next Draft job runs', async () => {
  const url = `${DB}_owners_stray`;
  const e = await library(url, [strayPlugin]);
  await e.init();
  await e.createTable('main', 'books', obj({ title: str }));
  const { job: stray } = await e.requestStray('main');
  const { job: migration } = await e.migrate('main', ADD_PAGES, { wait: false });
  await library(url, [strayPlugin], { worker: true });
  await until('the stray job failed', async () => (await jobRow(url, stray)).state === 'failed');
  await until('the migration is done', async () => (await jobRow(url, migration!)).state === 'done');
});
