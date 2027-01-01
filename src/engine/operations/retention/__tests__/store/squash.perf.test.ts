// Performance (skipped unless RETENTION_PERF_URL names a database; its `revisium` schema is dropped and made again):
// the sweep over one revision of 1M new row versions (pass 0) and one of 1M tombstones (pass 1). Per chunk, the index
// tuples read per version visited stay flat from the first 100 chunks to the last: no work grows with the cursor; the
// counters are read inside the chunk's transaction, where they are not yet flushed. SCALE (default 1) scales the rows.
import assert from 'node:assert/strict';
import { test } from 'vitest';
import pg from 'pg';
import { createSchema, dropSchema, point, type Q, type Scope } from '../../../../foundation/db/index.ts';
import { branchTables, commitDraft, insertProject } from '../../../../versioning/branches/index.ts';
import { versionTables } from '../../../../versioning/versions/index.ts';
import { callTables } from '../../../../versioning/call-context/index.ts';
import { jobTables } from '../../../../runtime/jobs/index.ts';
import { generationTables, type Group } from '../../../../runtime/generations/index.ts';
import { indexTables } from '../../../../data/indexes/index.ts';
import { tables } from '../../store/tables.ts';
import { afterCommit } from '../../store/policy.ts';
import { pinRev } from '../../store/pins.ts';
import { forget, sweep } from '../../store/squash.ts';

const URL = process.env.RETENTION_PERF_URL;
const ROWS = Math.round(1_000_000 * Number(process.env.SCALE ?? 1));
const TBL = '00000000-0000-0000-0000-0000000000aa';
const STATS = `select coalesce(sum(pg_stat_get_xact_tuples_returned(c.oid)) filter (where c.relkind = 'i'), 0)::bigint as index
  from pg_class c where c.oid in (select indexrelid from pg_index where indrelid in ('ver'::regclass, 'rev'::regclass))`;

test(
  'a squash sweep reads as many index tuples per version in its last chunks as in its first',
  { skip: !URL },
  async () => {
    const db = new pg.Pool({ connectionString: URL, options: '-c search_path=revisium' });
    const c = await db.connect();
    try {
      const run = await revisions(c);
      for (const pass of [0, 1]) {
        const [first, last] = await swept(c, run, pass);
        assert.ok(last <= first * 1.5 + 0.5, `pass ${pass}: ${first} index tuples per version first, ${last} last`);
      }
      assert.equal(await unseen(c, run), 0, 'no version is left that no kept revision shows');
    } finally {
      c.release();
      await db.end();
    }
  },
);

// Branch `main` of a new project: a pinned base; then revisions of nothing, ROWS rows, their tombstones, all three
// forgotten before the last. The first is the group's floor, whose own versions the sweep does not walk.
async function revisions(c: pg.PoolClient) {
  await dropSchema(c);
  await createSchema(c, [branchTables, versionTables, callTables, jobTables, generationTables, tables, indexTables]);
  const s = await insertProject(c, 'perf', 'main');
  const b: number = (await c.query('select id from branch where project = $1', [s.project])).rows[0].id;
  await pinRev(c, await committed(c, s, b), 'base');
  const r1 = await committed(c, s, b);
  await written(
    c,
    `insert into ver (tbl, uid, seq, branch, id, data, created, updated)
    select $1, gen_random_uuid(), (select draft from branch where id = $2), $2, 'r' || lpad(i::text, 7, '0'),
    jsonb_build_object('x', i), '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z' from generate_series(1, $3) i`,
    [TBL, b, ROWS],
  );
  const r2 = await committed(c, s, b);
  await written(
    c,
    `with d as (update ver set ended = (select draft from branch where id = $2) where branch = $2 and tbl = $1 and ended is null returning uid)
    insert into ver (tbl, uid, seq, branch) select $1, uid, (select draft from branch where id = $2), $2 from d`,
    [TBL, b],
  );
  const r3 = await committed(c, s, b);
  const r4 = await committed(c, s, b);
  await c.query('begin');
  const { groups } = await forget(c, b, [r1, r2, r3], r4);
  await c.query('commit');
  return { b, group: groups[0] };
}

// One bulk statement into the Draft, as an import's load writes.
async function written(c: Q, statement: string, values: unknown[]) {
  await c.query(`begin; set local revisium.bulk = 'on'`);
  await c.query(statement, values);
  await c.query('commit');
  await c.query('analyze ver');
}

async function committed(c: Q, s: Scope, b: number): Promise<string> {
  await c.query('begin');
  const p = await point(c, s, { branch: 'main', at: 'draft' });
  await commitDraft(c, p, afterCommit(b));
  await c.query('commit');
  return String(p.rev);
}

// Index tuples per version visited, the mean of the first 100 chunks and of the 100 before the last (a short one).
async function swept(c: pg.PoolClient, { b, group }: { b: number; group: Group }, pass: number) {
  const g: Group = { ...group, pass, cursor: null };
  const per: number[] = [];
  do {
    await c.query('begin');
    const before = (await c.query(STATS)).rows[0].index;
    const r = await sweep(c, b, g);
    per.push((Number((await c.query(STATS)).rows[0].index) - Number(before)) / Math.max(r.n, 1));
    await c.query('commit');
    g.cursor = r.cursor;
  } while (g.cursor);
  const mean = (xs: number[]) => xs.reduce((a, x) => a + x, 0) / xs.length;
  return [mean(per.slice(0, 100)), mean(per.slice(-101, -1))];
}

const unseen = async (c: Q, { b }: { b: number }) =>
  (
    await c.query(
      `select count(*)::int as n from ver v where v.branch = $1 and not exists (select from rev r where r.branch = $1 and r.seq >= v.seq and r.seq < coalesce(v.ended, 9e18))`,
      [b],
    )
  ).rows[0].n;
