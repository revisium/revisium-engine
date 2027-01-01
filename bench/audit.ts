// The audit module's storage, reads and cut at volume. Not a test, not counted.
// Usage: DATABASE_URL=… tsx bench/audit.ts [N] [PUTS]   (N rows per batched load, default 1,000,000; PUTS single puts,
// default N). WRITERS: writers of the single puts (default 1; each on its own connection, ten to an engine). OUT: the
// JSON lines (one per measurement, with its samples), default <tmp>/revisium-bench-audit.jsonl.
// On a fresh database (reset), level `edits`, actor `bench`:
//   storage: (a) PUTS single puts of new rows of `a` (the first 2,000 by one writer, timed one by one; the rest by WRITERS),
//      then 1,000 puts by no actor; (b) N rows of `b` by putMany of 1,000; (c) one patchMany job over them; after each,
//      `vacuum analyze` and the bytes of audit_edit per edit and per row written, and against ver;
//   migration: a migration adding a field to the N rows of `b`, then commit: the edit count before and after, and its events;
//   reads: at that volume, each pair interleaved (base read, then the audit read; 21 pairs, medians): get / blame,
//      the base history page of 100 / the page with writers; the first and second page of `log` with edits, by actor;
//      `editors` of a Draft that changes 9,000 rows and removes 1,000, of one over 10,000, and of its revision; the plans;
//   cut: the cut at volume: 90 % of the edits aged 100 days, `cut()` until done (each step timed), the digests checked
//      against what was deleted, `digests` pages, the sizes before and after `vacuum`; then 1,000,000 events forged
//      (copies of a commit event, aged 400 days: the journal of years of commits), the first `log` page over them, their
//      bytes per event, and `cut()` with an events window of 365 days until done.
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import type { At } from '@revisium/engine';
import { make, putAll, SIDE } from './shared.ts';

process.env.AUDIT = 'edits';
const N = Number(process.argv[2] ?? 1_000_000);
const PUTS = Number(process.argv[3] ?? N);
const WRITERS = Number(process.env.WRITERS ?? 1);
const OUT = process.env.OUT ?? join(tmpdir(), 'revisium-bench-audit.jsonl');
const side = new pg.Pool({ connectionString: SIDE });
const one = async (text: string) => (await side.query(text)).rows[0];
const e = make();
await e.reset();
const audit = e.audit ?? assert.fail('set AUDIT: changes, edits or admin');
const draft: At = { branch: 'main', at: 'draft' };
const obj = (properties: object) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
await e.createTable('main', 'a', obj({ n: { type: 'number' } }));
await e.createTable('main', 'b', obj({ n: { type: 'number' } }));

const r2 = (x: number) => Math.round(x * 100) / 100;
const mid = (xs: number[]) => [...xs].sort((x, y) => x - y)[xs.length >> 1];
// One measurement: a readable line and a JSON line with its samples (ms) in the order they were taken.
function rec(op: string, xs: number[], extra: object = {}) {
  const s = [...xs].sort((x, y) => x - y);
  const line = { op, reps: xs.length, median: r2(mid(xs)), min: r2(s[0]), max: r2(s.at(-1)!), ...extra };
  appendFileSync(OUT, JSON.stringify({ ...line, ...(xs.length > 1 ? { samples: xs.map(r2) } : {}) }) + '\n');
  const more = Object.entries(extra).map(([k, v]) => `, ${k} ${typeof v === 'object' ? JSON.stringify(v) : v}`);
  console.log(
    `${op}: median ${line.median} ms (${xs.length}${xs.length > 1 ? `, ${line.min}–${line.max}` : ''})${more.join('')}`,
  );
}
const note = (op: string, extra: object) => rec(op, [0], extra);
const time = async (fn: () => Promise<unknown>) => {
  const t = performance.now();
  await fn();
  return performance.now() - t;
};
const started = performance.now();
const at = () => console.log(`  at ${Math.round((performance.now() - started) / 1000)} s`);

async function sizes(what: string, rows: number) {
  await side.query('vacuum analyze');
  const s = await one(
    `select pg_total_relation_size('revisium.audit_edit') as edits, pg_total_relation_size('revisium.ver') as ver,
       (select count(*) from revisium.audit_edit) as records`,
  );
  const [edits, records] = [Number(s.edits), Number(s.records)];
  note(`storage: ${what}`, {
    bytes: edits,
    edits: records,
    perEdit: r2(edits / records),
    perRow: r2(edits / rows),
    ofVer: `${((100 * edits) / Number(s.ver)).toFixed(1)} %`,
  });
}

// (a) Single puts of new rows: a sample by one writer, timed one by one; the rest by WRITERS writers.
const SAMPLE = Math.min(2000, PUTS);
const lat: number[] = [];
for (let i = 0; i < SAMPLE; i++) lat.push(await time(() => e.put('main', 'a', `a${i}`, { n: i })));
rec(`storage: (a) single put by one writer, ${SAMPLE} new rows`, lat);
const engines = Array.from({ length: Math.ceil(WRITERS / 10) }, () => make(undefined, false));
let next = SAMPLE;
const t0 = performance.now();
await Promise.all(
  Array.from({ length: WRITERS }, async (_, w) => {
    const p = engines[w % engines.length];
    for (let i = next++; i < PUTS; i = next++) await p.put('main', 'a', `a${i}`, { n: i });
  }),
);
if (PUTS > SAMPLE)
  note(`storage: (a) ${PUTS - SAMPLE} single puts by ${WRITERS} writers`, {
    seconds: Math.round((performance.now() - t0) / 1000),
    putsPerSec: Math.round((PUTS - SAMPLE) / ((performance.now() - t0) / 1000)),
  });
await Promise.all(engines.map((x) => x.close()));
const nobody = e.with({}); // no actor: its edits are `unknown`, digested under actor 0
for (let i = 0; i < 1000; i++) await nobody.put('main', 'a', `a${i}`, { n: -i });
await sizes(`(a) ${PUTS} + 1,000 single puts`, PUTS + 1000);
at();
for (let k = 0; k < N / 1000; k++)
  await e.putMany(
    'main',
    'b',
    Array.from({ length: 1000 }, (_, i) => ({ id: `b${k * 1000 + i}`, data: { n: i } })),
  );
await e.commit('main');
await sizes(`(a) + (b) ${N} rows by putMany of 1,000`, PUTS + 1000 + N);
at();
await e.patchMany('main', 'b', { where: {} }, [{ op: 'replace', path: '/n', value: 1 }]);
await e.commit('main');
await sizes(`(a) + (b) + (c) one patchMany job over ${N}`, PUTS + 1000 + 2 * N);
at();

const count = async (t: string) => Number((await one(`select count(*) from revisium.${t}`)).count);
const editsBefore = await count('audit_edit');
await e.migrate('main', [{ table: 'b', op: 'add', path: ['m'], schema: { type: 'number' }, default: 0 } as any]);
await e.commit('main');
const migration = (await audit.log({ op: 'job' })).items.filter((i) => i.detail?.kind === 'migrate');
note(`migration of ${N} rows`, {
  edits: `${editsBefore} → ${await count('audit_edit')}`,
  phases: migration.map((i) => i.detail?.phase).reverse(),
});
at();

// A row with 150 versions (a commit each), for the history page.
for (let i = 0; i < 150; i++) {
  await e.put('main', 'a', 'hot', { n: i });
  await e.commit('main');
}
// 21 pairs, the base read then the audit read, so that both meet the same machine.
async function pair(
  what: [string, string],
  base: (i: number) => Promise<unknown>,
  read: (i: number) => Promise<unknown>,
) {
  const [xs, ys] = [[] as number[], [] as number[]];
  for (let i = 0; i < 21; i++) {
    xs.push(await time(() => base(i)));
    ys.push(await time(() => read(i)));
  }
  rec(`reads: ${what[0]}`, xs);
  rec(`reads: ${what[1]}`, ys, { ratio: r2(mid(ys) / mid(xs)) });
}
async function median(what: string, fn: () => Promise<unknown>) {
  const xs: number[] = [];
  for (let i = 0; i < 21; i++) xs.push(await time(fn));
  rec(`reads: ${what}`, xs);
}
note('reads: volume', { edits: await count('audit_edit'), events: await count('audit_event') });
const ids = Array.from({ length: 21 }, (_, i) => `b${(i * 7919) % N}`);
const aIds = Array.from({ length: 21 }, (_, i) => `a${(i * 7919) % PUTS}`);
await pair(
  ['get', 'blame'],
  (i) => e.get(draft, 'b', ids[i]),
  (i) => audit.blame(draft, 'b', ids[i]),
);
await pair(
  ['get of a single-put row', 'blame of a single-put row'],
  (i) => e.get(draft, 'a', aIds[i]),
  (i) => audit.blame(draft, 'a', aIds[i]),
);
await pair(
  ['history page of 100 (base)', 'history page of 100 with writers'],
  () => e.history(draft, 'a', { id: 'hot', limit: 100 }),
  () => audit.history(draft, 'a', 'hot', { limit: 100 }),
);
await median('log, first page of 100 with edits', () => audit.log({ edits: true }));
const first = await audit.log({ edits: true });
await median('log, second page of 100 with edits', () => audit.log({ edits: true, after: first.next }));
await median('log, first page of 100 with edits, by actor', () => audit.log({ edits: true, actor: 'bench' }));
await median('log, first page of 100 events (no edits)', () => audit.log());
// A Draft of 10,000 changed rows of b: 9,000 written, 1,000 removed.
await putAll(
  e,
  'main',
  'b',
  Array.from({ length: 9000 }, (_, i) => ({ id: `b${i}`, data: { n: 2, m: 0 } })),
);
await e.removeMany('main', 'b', { ids: Array.from({ length: 1000 }, (_, i) => `b${9000 + i}`) });
await median('editors of a Draft of 10,000 changed rows', () => audit.editors(draft));
note('reads: editors', { answer: await audit.editors(draft) });
await e.putMany('main', 'b', [{ id: 'b10000', data: { n: 2, m: 0 } }]);
note('reads: editors over 10,000', { answer: await audit.editors(draft) });
const { rev } = await e.commit('main');
await median('editors of that revision (10,001 changed rows)', () => audit.editors({ rev }));
at();

// The plans of the module's statements (as the module sends them; the uid and the instant of one row of b).
const row = await one(
  `select v.uid, v.updated from revisium.ver v where v.tbl = (select uid from revisium.ver where id = 'b' and tbl = '00000000-0000-0000-0000-000000000000' limit 1) and v.id = '${ids[0]}' order by seq desc limit 1`,
);
const plan = async (what: string, text: string) =>
  console.log(
    `plan ${what}:\n${(await side.query(`explain ${text}`)).rows.map((r) => `  ${r['QUERY PLAN']}`).join('\n')}`,
  );
await side.query('set search_path to revisium');
await plan(
  'the join',
  `select id from audit_edit w, (select '${row.updated}'::timestamptz as at, false as removed) x where w.project = 1 and w.at >= x.at
   and w.at < case when x.removed then 'infinity' else x.at + '1 ms' end
   and w.branch = any(array[1]) and (w.op = 'remove') = x.removed and w.op <> 'rename' and (w.uids @> array['${row.uid}'::uuid] or (w.uids is null and w.tbl = '${row.uid}'))
   order by (w.branch = 1) desc, (w.uids is null), w.id desc limit 1`,
);
await plan(
  'log with edits',
  `select id from ((select id from audit_event where project = 1 order by id desc limit 101)
   union all (select id from audit_edit where true and project = 1 order by id desc limit 101)) e order by id desc limit 101`,
);
await plan(
  'the cut',
  `select e.id from audit_edit e where e.project = 1 and e.at < now() - interval '90 days' order by e.at limit 10000`,
);
await side.query('reset search_path');

// The cut at volume: 90 % of the edits aged 100 days; the cut with the default window (90 days) until done.
const totals = `select count(*)::bigint as calls, coalesce(sum(n), 0)::bigint as rows from revisium.audit_edit`;
const all = await one(totals);
await side.query(`update revisium.audit_edit set at = at - interval '100 days' where id % 10 <> 0`);
const aged = await one(`${totals} where at < now() - interval '90 days'`);
await side.query('vacuum analyze revisium.audit_edit');
const bytes = async (t: string) => Number((await one(`select pg_total_relation_size('revisium.${t}') as b`)).b);
const editBytes = await bytes('audit_edit');
async function cutAll(what: string) {
  const steps: number[] = [];
  for (let done = false; !done;) steps.push(await time(async () => ({ done } = await audit.cut())));
  rec(`cut: ${what}: cut() steps`, steps, {
    steps: steps.length,
    seconds: r2(steps.reduce((x, y) => x + y, 0) / 1000),
  });
}
await cutAll(`${aged.calls} of ${all.calls} edits aged`);
const left = await one(totals);
const digested = await one(
  `select coalesce(sum(calls), 0)::bigint as calls, coalesce(sum(rows), 0)::bigint as rows, count(*)::int as digests from revisium.audit_digest`,
);
await side.query('vacuum analyze revisium.audit_edit');
note('cut: after the cut', {
  edits: `${all.calls} → ${left.calls}`,
  deleted: { calls: all.calls - left.calls, rows: all.rows - left.rows },
  digested,
  check: Number(digested.calls) === all.calls - left.calls && Number(digested.rows) === all.rows - left.rows,
  auditEditBytes: `${editBytes} → ${await bytes('audit_edit')} (after vacuum; the file keeps its pages for reuse)`,
  digestBytes: await bytes('audit_digest'),
});
await pair(
  ['digests, first page', 'digests, first page by actor'],
  () => audit.digests(),
  () => audit.digests({ actor: 'bench' }),
);
note('cut: digests', { answer: (await audit.digests()).items });
at();

// The events at volume: a million copies of a commit event, aged 400 days (new ids: the newest in `log`).
const EVENTS = 1_000_000;
await side.query(
  `insert into revisium.audit_event (project, branch, actor, op, level, at, rev, detail)
   select project, branch, actor, op, level, now() - interval '400 days' + g * interval '1 ms', rev, detail
   from (select * from revisium.audit_event where op = 'commit' order by id desc limit 1) c, generate_series(1, ${EVENTS}) g`,
);
await side.query('vacuum analyze revisium.audit_event');
const events = await count('audit_event');
note('cut: events forged', { events, bytesPerEvent: r2((await bytes('audit_event')) / events) });
await median(`log, first page of 100 events at ${events} events`, () => audit.log());
await median(`log, first page of 100 with edits at ${events} events`, () => audit.log({ edits: true }));
await audit.setKeep({ events: '365d' });
await cutAll(`${EVENTS} events out of a 365-day window`);
note('cut: events after the cut', { events: `${events} → ${await count('audit_event')}` });
at();
await e.close();
await side.end();
