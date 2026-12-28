// Crash and lease (pilot): a worker killed mid-job holds its lease until it lapses; only then another worker takes the
// job, and it finishes with the result the uninterrupted job gives.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { commit, draft, migrate, nowait, putMany, rows, settle, table } from '../dsl/actions.ts';
import { session } from '../dsl/run.ts';
import { num, obj, str } from '../dsl/schema.ts';
import { DB, engine, q, SIDE, SLACK, until } from '../harness/db.ts';

const WORKER = new URL('../harness/worker.ts', import.meta.url).pathname;
// 40,000 rows in the 20 chunks a putMany takes (at most 2,000 rows each).
const CHUNKS = Array.from({ length: 20 }, (_, k) => k);
const chunk = (k: number) =>
  Array.from({ length: 2000 }, (_, i) => ({
    id: `r${String(k * 2000 + i).padStart(6, '0')}`,
    data: { n: k * 2000 + i, g: 'a' },
  }));

void test('crash: kill -9 of the worker mid-job; its lease lapses, another worker takes the job only then and finishes it', async () => {
  const s = await session({ engine: await engine(DB, { worker: false }), model: false });
  await s.do(
    table('t', obj({ n: num, g: str })),
    CHUNKS.map((k) => putMany('t', chunk(k))),
    commit(),
  );
  await s.do(nowait(migrate([{ op: 'add', table: 't', path: ['x'], schema: num, default: 7 }], { label: 'm' })));
  const job = s.label('m').e.job;
  const lease = async () =>
    (await q(`select holder, until, clock_timestamp() as now from lease where name = $1`, [`job:${job}`]))[0];
  // A child killed between two steps holds no lease (what it sent last may land after its death): another one.
  let dead;
  for (let k = 0; k < 5 && !dead; k++) {
    const w = spawn(process.execPath, ['--conditions=@revisium/source', '--import', 'tsx', WORKER], {
      stdio: 'inherit',
      env: CHILD_ENV,
    });
    await until(
      'a child runs the job',
      async () => (await s.side.p.job(job)).phase === 'scan' && (await lease()), // a step committed, the scan begun
    );
    w.kill('SIGKILL');
    if (w.exitCode === null && w.signalCode === null) await once(w, 'exit');
    await until('the connections of the dead worker closed', childGone); // nothing it sent lands after this
    dead = await lease();
  }
  assert.ok(dead, 'the dead worker still holds the lease');
  await engine(); // a second worker, with the default lease
  let next;
  await until('another holder, or 10 s past the lapse', async () => {
    next = await lease();
    return next && (next.holder !== dead.holder || next.now - dead.until > 10_000 * SLACK);
  });
  assert.notEqual(next!.holder, dead.holder, 'nobody takes the lapsed lease');
  assert.ok(
    next!.now >= dead.until,
    `taken at ${next!.now.toISOString()}, the lease ran to ${dead.until.toISOString()}`,
  );
  assert.equal((await s.side.p.waitJob(job)).state, 'done');
  await s.do(
    settle(),
    rows(draft(), 't', Object.fromEntries(CHUNKS.flatMap(chunk).map((r) => [r.id, { ...r.data, x: 7 }]))),
  );
  await s.end();
});

// Regression and feature tests (counted apart): flakes, to the end of the file. The child's backends are known by their application name. Once none is in a statement or a
// transaction, whatever the child sent before its death has landed (a backend ends its statement before it sees the
// closed socket), so the lease read next is final: no renewal or release of it lands after the read (the read used to
// follow a 300 ms sleep). An idle one does not count: through a transaction-mode pooler the backend the child used last
// stays in the pool, idle and under the child's name, until another client takes it.
const CHILD_NAME = 'crash-test-worker';
const CHILD_ENV = { ...process.env, PGAPPNAME: CHILD_NAME };
const childGone = async (url = SIDE) =>
  !(
    await q(
      `select from pg_stat_activity where datname = current_database() and application_name = $1 and state <> 'idle'`,
      [CHILD_NAME],
      url,
    )
  ).length;

// audit-crash: a worker with the audit module killed mid patchMany job; the step it did not commit
// leaves no edit, and once another worker ends the job every row is edited once, by its requester (A2, A4, A7).
import { audit } from '@revisium/engine';
import { editInvariants, journalInvariants } from '../invariants/audit.ts';
const AUDIT_WORKER = new URL('../harness/audit-worker.ts', import.meta.url).pathname;
void test('audit-crash: kill -9 of a worker mid patchMany job; once another finishes it, the journal holds', async () => {
  const url = `${DB}_audit_crash`;
  const e = await engine(url, { worker: false, audit: audit({ level: 'edits' }) });
  await e.createTable('main', 't', obj({ n: num, g: str }));
  for (const k of CHUNKS) await e.putMany('main', 't', chunk(k));
  await e.commit('main');
  const patch = [{ op: 'replace', path: '/g', value: 'b' }] as const;
  const { job } = await e.with({ actor: { id: 'alice' } }).patchMany('main', 't', { where: {} }, [...patch], {
    wait: false,
  });
  const edited = async () => (await q('select from audit_edit where job = $1', [job], url)).length;
  const w = spawn(process.execPath, ['--conditions=@revisium/source', '--import', 'tsx', AUDIT_WORKER], {
    stdio: 'inherit',
    env: { ...CHILD_ENV, DATABASE_URL: url },
  });
  await until('a step of the job committed', async () => (await edited()) > 0);
  w.kill('SIGKILL');
  if (w.exitCode === null && w.signalCode === null) await once(w, 'exit');
  await until('the connections of the dead worker closed', () => childGone(`${SIDE}_audit_crash`));
  assert.ok((await e.job(job!)).state !== 'done', 'killed mid-job');
  await engine(url, { audit: audit({ level: 'edits' }) }); // another worker
  assert.equal((await e.waitJob(job!)).state, 'done');
  assert.ok((await e.list({ branch: 'main', at: 'draft' }, 't')).items.every((r) => (r.data as any).g === 'b'));
  assert.deepEqual([...(await journalInvariants(url, 'edits')), ...(await editInvariants(url))], []);
});
