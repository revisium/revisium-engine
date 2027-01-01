// Regression and feature tests (counted apart): the whole file. A recorder that stands
// in for the audit module where a test needs the facts themselves: every call and job step it is given goes into a table
// of its own (owner `facts`, one row per fact, a row without a fact for a call that brought none). Its member on a
// project handle (`audit`): `calls()`. Then the invariants A2 and A7 over what it kept, and the chain steps that read it.
import { test } from 'vitest';
import type { CallInfo, Fact, Q, Recorder, Storage } from '../../src/extensions/plugins/authoring.ts';
import { engine, q, type EngineOptions, type Eng } from './db.ts';
import { runChain, type Options } from '../dsl/run.ts';
import type { Step } from '../dsl/actions.ts';

// What a test asks of the recorder: the fact kinds it takes (all by default); `quiet`: a call without facts is not kept
// (a recorder that records rows only, as at level `changes` one that records nothing of a row write); `failAt`: the nth
// `failOn`: `record` throws at the first call of that name (a job's step: 'job <kind>'); `tickOn`: a call of that name queues the
// storage's upkeep step `tick`.
export type RecorderOptions = { takes?: Fact['kind'][]; quiet?: true; failOn?: string; tickOn?: string };

const DDL = `
  create table facts_log (
    n bigint generated always as identity primary key, xid bigint not null default txid_current(),
    at timestamptz not null default now(), project int, branch int, op text not null, actor text, request text, job bigint,
    fact jsonb
  )`;
const store = (c: Q) => ({
  async keep(call: CallInfo, facts: (Fact | null)[]) {
    await c.query(
      `insert into facts_log (project, branch, op, actor, request, job, fact)
       select coalesce(
           (f->>'project')::int, $1, (select project from branch where id = (f->>'branch')::int),
           (select b.project from job j join branch b on b.id = j.branch where j.id = $5)
         ),
         (f->>'branch')::int, $2, $3, $4, $5, f
       from unnest($6::jsonb[]) f`,
      [call.project ?? null, call.op, call.actor?.id ?? null, call.request ?? null, call.job ?? null, facts],
    );
  },
  // The calls of project `name` as '<method>[: <fact>, …]' (a job's step: 'job <kind>: …'), from record `after` on;
  // a fact that names branches carries their names (`names`).
  async calls(name: string, after: number) {
    const { rows } = await c.query(
      `select max(n) as n, op, job, array_remove(array_agg(fact || jsonb_build_object('names', (
           select jsonb_agg(b.name order by b.name) from branch b
           where b.id::text in (select jsonb_array_elements_text(fact->'branches'))
         )) order by n), null) as facts
       from facts_log
       where project = (select id from project where name = $1) and n > $2
       group by xid, op, job
       order by max(n)`,
      [name, after],
    );
    // a fact's kind; a row write's op; a job's phase; the names of the branches a scope names
    const shown = (f: any) =>
      f.kind === 'rows'
        ? `rows${f.op ? ` ${f.op}` : ''}`
        : f.kind === 'job'
          ? `job ${f.phase}`
          : `${f.kind}${f.names ? ` ${f.names.join(' ')}` : ''}`;
    const call = (r: any) =>
      `${r.job ? `job ${r.op}` : r.op}${r.facts.length ? `: ${r.facts.map(shown).join(', ')}` : ''}`;
    return { last: Number(rows.at(-1)?.n ?? after), calls: rows.map(call) };
  },
});
type Facts = ReturnType<typeof store>;

export function recorder(o: RecorderOptions = {}): Recorder {
  const storage: Storage<Facts> = {
    name: 'facts',
    format: 1,
    ddl: DDL,
    open: store,
    jobs: { tick: async (c) => (await store(c).keep({ op: 'tick', args: [] }, [null]), true) },
  };
  let failed = false;
  return {
    storage,
    takes: (kind) => !o.takes || o.takes.includes(kind),
    async record(c, call, facts, queue) {
      const named = call.job ? `job ${call.op}` : call.op;
      if (named === o.failOn && !failed && (failed = true)) throw new Error(`the recorder fails at ${named}`);
      if (call.op === o.tickOn) await queue(1, 'tick');
      if (facts.length || !o.quiet) await store(c).keep(call, facts.length ? facts : [null]);
    },
    api: (base) => {
      let after = 0;
      // the calls since the last read of them on this handle
      const calls = async () => {
        const out = await base.query((own) => own(storage).calls(base.project, after));
        after = out.last;
        return out.calls;
      };
      return { project: { calls }, engine: {} };
    },
  };
}

// An engine of its own database (`<lane db>_<name>`) with a recorder from its first call.
export const auditedUrl = (name: string, base = process.env.DATABASE_URL!) => `${base}_${name}`;
export const audited = (name: string, o: RecorderOptions = {}, more: EngineOptions = {}): Promise<Eng> =>
  engine(auditedUrl(name), { ...more, audit: recorder(o) });

// A2: every version a Draft or Head shows has a record of its uid (or of its table, table-wide) at its `updated` instant,
// unless it is dated before the first record of its project (an exact import keeps the package's times). A7: no two records of one
// job name one uid at one instant; the records of a patchMany or removeMany job count the rows it wrote.
export async function auditInvariants(sideUrl: string): Promise<string[]> {
  const unrecorded = await q(
    `select b.name as branch, v.id, v.updated
     from branch b
     cross join lateral (values (b.head), (b.draft)) pt(rev)
     join ver v on v.tbl::text <> '00000000-0000-0000-0000-000000000000' and v.id is not null
       and visible(v.uid, v.seq, b.id, pt.rev)
     where b.deleted is null
       and v.updated::timestamptz >= (select min(at) from facts_log s where s.project = b.project)
       and not exists (
         select from facts_log f
         where f.fact->>'kind' = 'rows' and f.fact->>'op' is null
           and f.at >= v.updated::timestamptz and f.at < v.updated::timestamptz + interval '1 millisecond'
           and (f.fact->'uids' ? v.uid::text or (f.fact->'uids' = 'null' and f.fact->>'table' = v.tbl::text))
       )`,
    [],
    sideUrl,
  );
  const twice = await q(
    `select f.job, u.uid, f.at
     from facts_log f, jsonb_array_elements_text(f.fact->'uids') u(uid)
     where f.job is not null and f.fact->>'kind' = 'rows' and jsonb_typeof(f.fact->'uids') = 'array'
     group by 1, 2, 3
     having count(*) > 1`,
    [],
    sideUrl,
  );
  const miscounted = await q(
    `select j.id, j.applied, coalesce(sum((f.fact->>'n')::int), 0) as recorded
     from job j
     left join facts_log f on f.job = j.id and f.fact->>'kind' = 'rows'
     where j.kind in ('patchMany', 'removeMany') and j.state = 'done' and not j.dry
     group by j.id
     having j.applied <> coalesce(sum((f.fact->>'n')::int), 0)`,
    [],
    sideUrl,
  );
  return [
    ...unrecorded.map((r) => `A2 ${r.branch}: ${r.id} at ${r.updated} has no record`),
    ...twice.map((r) => `A7 job ${r.job}: ${r.uid} recorded twice at ${r.at.toISOString()}`),
    ...miscounted.map((r) => `A7 job ${r.id}: wrote ${r.applied} rows, its records count ${r.recorded}`),
  ];
}

// A chain on an engine with the recorder (a database of its own per chain), then A2 and A7.
export function auditChain(name: string, database: string, steps: Step[], o: Options & RecorderOptions = {}) {
  test(name, async () => {
    const url = auditedUrl(database);
    const sideUrl = auditedUrl(database, process.env.SIDE_URL ?? process.env.DATABASE_URL);
    await runChain(steps, { ...o, engine: await audited(database, o), url });
    const bad = await auditInvariants(sideUrl);
    if (bad.length) throw new Error(bad.join('\n'));
  });
}
