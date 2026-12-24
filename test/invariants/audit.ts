// Regression and feature tests (counted apart): the audit journal, the whole file.
// The invariants of the audit module's journal, read through the side connection, and a chain on an engine with the
// module (a database of its own per chain) that ends with them.
import { test } from 'node:test';
import { audit, type Level } from '@revisium/engine';
import { engine, q } from '../harness/db.ts';
import { auditedUrl } from '../harness/recorder.ts';
import { runChain, type Options } from '../dsl/run.ts';
import type { Step } from '../dsl/actions.ts';

// The job kinds with phases (queued, visible, failed, cancelled).
const PHASED = ['migrate', 'upgrade', 'patchMany', 'removeMany', 'import', 'apply'];
const ADMIN_ONLY = ['off', 'admin'];

// A1: every actor of an event is in audit_actor. A3 (level `changes`): every revision has one commit event (the one a
// project starts with: none), and the revision of every commit event exists, or a squash or its project's purge removed
// it. A4 (level `changes`): a phased job has one `queued`, one `visible` if it is done, one `failed` if it failed, at
// most one `cancelled`; a dry one none; an event with a job is a phase, a squash or a cancel.
export async function journalInvariants(url: string, level: Level): Promise<string[]> {
  const strangers = await q(
    `select id from audit_event e where actor is not null and not exists (select from audit_actor a where a.n = e.actor)`,
    [],
    url,
  );
  const bad = strangers.map((r) => `A1 event ${r.id}: its actor is not in audit_actor`);
  if (ADMIN_ONLY.includes(level)) return bad;
  const commits = await q(
    `select r.seq::text as rev, count(e.id)::int as events
     from rev r
     join branch b on b.id = r.branch
     left join audit_event e on e.rev = r.seq and e.op in ('commit', 'publishChangeSet')
     group by r.seq, b.id
     having count(e.id) <> 1
       and not (count(e.id) = 0 and b.forked_from is null and r.seq = (select min(seq) from rev where branch = b.id))`,
    [],
    url,
  );
  const lost = await q(
    `select e.rev::text from audit_event e
     where e.rev is not null and not exists (select from rev where seq = e.rev)
       and not exists (select from audit_event s where s.op = 'squash' and s.detail->'removed' ? e.rev::text)
       and exists (select from project where id = e.project)`,
    [],
    url,
  );
  const jobs = await q(
    `select j.id, j.kind, j.state, j.dry or j.args->>'dry' = 'true' as dry,
       coalesce(array_agg(e.detail->>'phase') filter (where e.id is not null), '{}') as phases
     from job j
     left join audit_event e on e.job = j.id and e.op = 'job'
     where j.kind = any($1)
     group by j.id`,
    [PHASED],
    url,
  );
  const stray = await q(
    `select id, op from audit_event where job is not null and op not in ('job', 'squash', 'cancelJob')`,
    [],
    url,
  );
  const times = (phases: string[], phase: string) => phases.filter((p) => p === phase).length;
  const misphased = jobs.filter(({ dry, state, phases }) =>
    dry
      ? phases.length > 0
      : times(phases, 'queued') !== 1 ||
        times(phases, 'visible') !== Number(state === 'done') ||
        times(phases, 'failed') !== Number(state === 'failed') ||
        times(phases, 'cancelled') > Number(state === 'cancelled'),
  );
  return [
    ...bad,
    ...commits.map((r) => `A3 revision ${r.rev}: ${r.events} commit events`),
    ...lost.map((r) => `A3 a commit event names revision ${r.rev}, which no squash removed`),
    ...misphased.map((j) => `A4 job ${j.id} (${j.kind}, ${j.state}): phases ${j.phases.join(', ') || 'none'}`),
    ...stray.map((r) => `A4 event ${r.id} (${r.op}) names a job`),
  ];
}

// A chain on an engine with the audit module at `level` (default `changes`), then A1, A3 and A4; at `edits` A2 and A7.
export function moduleChain(name: string, database: string, steps: Step[], o: Options & { level?: Level } = {}) {
  void test(name, async () => {
    const url = auditedUrl(database);
    const e = await engine(url, { audit: audit({ level: o.level }) });
    await runChain(steps, { ...o, engine: e, url });
    const sideUrl = auditedUrl(database, process.env.SIDE_URL);
    const bad = await journalInvariants(sideUrl, o.level ?? 'changes');
    if (o.level === 'edits') bad.push(...(await editInvariants(sideUrl)));
    if (bad.length) throw new Error(bad.join('\n'));
  });
}

// A2: every version a Draft or Head shows has an edit of its uid (or of
// its table, table-wide) at its `updated` instant, unless it is dated before the first edit of its project (an exact
// import keeps the package's times). A7: no two edits of one job name one uid at one instant; the edits of a patchMany
// or removeMany job count the rows it wrote.
export async function editInvariants(url: string): Promise<string[]> {
  const unrecorded = await q(
    `select b.name as branch, v.id, v.updated
     from branch b
     cross join lateral (values (b.head), (b.draft)) pt(rev)
     join ver v on v.tbl::text <> '00000000-0000-0000-0000-000000000000' and v.id is not null
       and visible(v.uid, v.seq, b.id, pt.rev)
     where b.deleted is null
       and v.updated::timestamptz >= (select min(at) from audit_edit w where w.project = b.project)
       and not exists (
         select from audit_edit w
         where w.project = b.project and w.op not in ('rename', 'remove')
           and w.at >= v.updated::timestamptz and w.at < v.updated::timestamptz + interval '1 millisecond'
           and (w.uids @> array[v.uid] or (w.uids is null and w.tbl = v.tbl))
       )`,
    [],
    url,
  );
  const twice = await q(
    `select w.job, u.uid, w.at from audit_edit w, unnest(w.uids) u(uid) where w.job is not null
     group by 1, 2, 3 having count(*) > 1`,
    [],
    url,
  );
  const miscounted = await q(
    `select j.id, j.applied, coalesce(sum(w.n), 0)::int as recorded
     from job j
     left join audit_edit w on w.job = j.id
     where j.kind in ('patchMany', 'removeMany') and j.state = 'done' and not j.dry
     group by j.id
     having j.applied <> coalesce(sum(w.n), 0)`,
    [],
    url,
  );
  return [
    ...unrecorded.map((r) => `A2 ${r.branch}: ${r.id} at ${r.updated} has no edit`),
    ...twice.map((r) => `A7 job ${r.job}: ${r.uid} edited twice at ${r.at.toISOString()}`),
    ...miscounted.map((r) => `A7 job ${r.id}: wrote ${r.applied} rows, its edits count ${r.recorded}`),
  ];
}
