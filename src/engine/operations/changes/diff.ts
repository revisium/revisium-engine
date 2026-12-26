// Field-level compare: the rows `diff` lists between two points (net), paged in write order (per range: revision,
// table uid, row id; removed rows after), each with its points: the places whose stored values differ (objects by key,
// arrays by position, a union value or a pair one place; absent ≠ null), shown with the ids links name at each side's own
// point. A field rename is no change: the `from` row is first brought into the `to` shape by the shape-only steps (move,
// encode, decode) of the table's log after the `from` log, so a row that differs by them alone is not listed (the page may
// be short). Origins are derived, never stored, and only for a forward read (`from` an ancestor point of `to`):
// `formula` (a computed field at `to`), `migration` (the `from` row through all the steps holds the value), `removal` (that
// row with references to rows absent at `to` cleared or dropped holds it), else `authored`. A read in any other direction,
// a table whose logs diverged, or one whose steps move a field onto a removed one's path (no alignment): `unknown`.
import { isDeepStrictEqual as same } from 'node:util';
import type {
  At,
  CompareOptions,
  HistoryOptions,
  LogEntry,
  LogOp,
  Paging,
  Path,
  DiffSummary,
} from '../../foundation/types/types.ts';
import type pg from 'pg';
import { catalog, noTable, tableOnly, type Schemas } from '../../data/tables/catalog.ts';
import { plain, underPattern } from '../../foundation/kit/data.ts';
import { LIMIT, readPage } from '../../foundation/kit/page.ts';
import { after, ops, unitIn } from '../merge/merge.ts';
import { history, isForward, revisions } from '../merge/store/history.ts';
import { replay } from '../migrations/store/transform.ts';
import {
  SNAPSHOT,
  SNAPSHOT_FNS,
  snapshot,
  transaction,
  point,
  type Point,
  type Q,
  type Scope,
} from '../../foundation/db/index.ts';
import { fields } from '../../foundation/schema-model/tree.ts';
import { repair, type Edges } from '../../data/refs/edges.ts';
import { readable } from '../../data/refs/encode.ts';
import {
  type Candidate,
  candidates,
  CATALOG,
  changeCounts,
  changedPage,
  changeRanges,
  diffRows,
  MAX_UID,
  oneSided,
  type OneSided,
  oneSidedRows,
  type Range,
  rowsAt,
} from '../../versioning/versions/index.ts';
import type { CtxOf, Plugin } from '../../runtime/plugin-host/plugin.ts';

type Uses = { db: pg.Pool; plugins: Plugin[]; schemas: Schemas; edges: Edges; ctxOf: CtxOf };
type Point_ = { path: Path; before?: unknown; after?: unknown; origin?: string };
const SHAPE = ['move', 'encode', 'decode'];
// A number whose text a JS number does not keep (beyond 2^53, too many digits).
function lossy(x: unknown, source: string) {
  if (typeof x !== 'number') return false;
  return String(x) !== (source.includes('.') ? source.replace(/\.?0+$/, '') : source);
}
// JSON text parsed without loss: a lossy number stays its text.
const exact = (t: string | null) =>
  t === null ? undefined : JSON.parse(t, (_: string, x: any, c?: any) => (lossy(x, c.source) ? c.source : x));
const nest = (x: unknown): boolean => plain(x) || Array.isArray(x);
const valueAt = (x: any, p: Path) => p.reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), x);
// A place in the walk: range (by ancestor), pass (0 rows, 1 removals; 2 the rows of tables one side lacks, after every
// range) and the index key of the last candidate passed.
type Position = { ancestor: number; pass: number; after: string[] };
const ONE_SIDED = 2;
const oneSidedStart: Position = { ancestor: -1, pass: ONE_SIDED, after: [CATALOG, ''] };
// The start of a pass: past every key at `lo` (no v4 uuid is all f), so the index scan begins after `lo`'s versions.
const start = (r: Range, pass: number): Position => ({
  ancestor: r.ancestor,
  pass,
  after: pass ? [r.lo, MAX_UID] : [r.lo, MAX_UID, ''],
});
const keyOf = (pass: number, c: Candidate) => {
  if (pass === ONE_SIDED) return [c.tbl, c.id!];
  return pass ? [c.seq, c.uid] : [c.seq, c.tbl, c.id!];
};
const past = (p: Position, c: Candidate): Position => ({ ...p, after: keyOf(p.pass, c) });
// After a pass is done: the removals of its range, then the next range, then the one-sided tables (none: the walk is done).
function following(ranges: Range[], sided: OneSided[], p: Position): Position | null {
  const here = ranges.find((r) => r.ancestor === p.ancestor);
  const later = ranges.find((r) => r.ancestor > p.ancestor);
  if (p.pass === ONE_SIDED) return null;
  if (here && p.pass === 0) return start(here, 1);
  if (later) return start(later, 0);
  return sided.length ? oneSidedStart : null;
}
// The walk's start: the first range's rows, or the one-sided tables when no range has versions.
function firstOf(ranges: Range[], sided: OneSided[]): Position | null {
  if (ranges.length) return start(ranges[0], 0);
  return sided.length ? oneSidedStart : null;
}
// The next batch: enough candidates for the entries still missing at the yield seen so far; ×4 when nothing came yet.
const batch = (missing: number, examined: number, found: number) =>
  found ? Math.ceil((missing * examined) / found) : Math.max(missing, 4 * examined);
// The places whose values differ.
function points(a: any, b: any, unit: (p: Path) => boolean, p: Path = []): Point_[] {
  if (same(a, b)) return [];
  const byKey = nest(a) && nest(b) && Array.isArray(a) === Array.isArray(b) && !unit(p);
  if (!byKey) return [{ path: p, ...(a === undefined ? {} : { before: a }), ...(b === undefined ? {} : { after: b }) }];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .sort(Array.isArray(a) ? () => 0 : undefined)
    .flatMap((k) => points(a[k], b[k], unit, [...p, k]));
}
// What happened to a row between the points (and its earlier id, renamed).
function changeOf(r: { from_id: string | null; to_id: string | null }) {
  if (!r.from_id) return { kind: 'added' };
  if (!r.to_id) return { kind: 'removed' };
  return { kind: 'changed', ...(r.from_id !== r.to_id ? { renamedFrom: r.from_id } : {}) };
}
// A catalog row's steps between the points: none, the steps, or diverged logs.
function stepsField(steps: LogEntry[] | null) {
  if (steps === null) return { diverged: true };
  return steps.length ? { steps } : {};
}

async function comparePoints(engine: Uses, q: Q, from: Point, to: Point, o: CompareOptions = {}) {
  const limit = o.limit ?? LIMIT;
  const [cf, ct, tf, tt] = [
    await catalog(q, from, true),
    await catalog(q, to, true),
    await engine.schemas.tables(q, from),
    await engine.schemas.tables(q, to),
  ];
  const uidOf = (name: string) => {
    const uid = [...tt, ...tf].find((t) => t.name === name)?.uid;
    if (uid === undefined) throw noTable(name);
    return uid;
  };
  const tbls = o.tables?.map(uidOf) ?? null;
  const forward = await isForward(q, from, to);
  const logs = (u: string) => [cf, ct].map((c) => c.content.find((r) => r.uid === u)?.data);
  const stepsOf = (u: string) => {
    const [was, now] = logs(u);
    return was && now ? after(was.log, now.log) : [];
  };
  const derived = (ns: any[]) =>
    engine.plugins.filter((p) => p.derived).flatMap((p) => fields(ns, p.keyword).map((f) => f.keys));
  const shown = async (p: Point, ns: any[], data: Map<string, any>) =>
    new Map(
      (
        await readable(
          engine.edges,
          engine.ctxOf(q, p),
          ns,
          [...data].map(([k, d]) => ({ k, data: d })),
        )
      ).map((r) => [r.k, r.data]),
    );

  // The entries of candidate rows of one table (its uid `u`), in their order; rows equal after alignment are left out.
  async function entries(u: string, rs: Awaited<ReturnType<typeof changedPage>>) {
    if (u === CATALOG)
      return rs.map((r) => ({
        key: `${r.tbl}.${r.uid}`,
        table: r.to_id ?? r.from_id,
        ...changeOf(r),
        ...stepsField(stepsOf(r.uid)),
        fields: points(exact(r.from_text)?.schema, exact(r.to_text)?.schema, () => false),
      }));
    const [f, t] = [tf.find((x) => x.uid === u), tt.find((x) => x.uid === u)];
    const steps = stepsOf(u);
    const l = ops(steps);
    const ns = (t ?? f)!.nodes;
    // a move into a place a removal before it emptied: the rows cannot be brought into shape
    const intoRemoved = (m: LogOp, i: number) =>
      m.op === 'move' && l.slice(0, i).some((r) => r.op === 'remove' && underPattern(m.to, r.path));
    const aligned = steps !== null && !l.some(intoRemoved);
    const shape = aligned ? l.filter((m) => SHAPE.includes(m.op)) : [];
    const old = rs.filter((r) => r.from_id).map((r) => r.uid);
    const through = async (ms: typeof l) =>
      new Map((await replay(q, from, ms, old, true)).map((r) => [r.k, exact(r.data)]));
    const a = shape.length ? await through(shape) : new Map(rs.map((r) => [r.uid, exact(r.from_text)]));
    const b = new Map(rs.map((r) => [r.uid, exact(r.to_text)]));
    const migrates = forward && l.length > shape.length; // steps that change values, not only the shape
    const full = migrates ? await through(l) : a;
    const held = [
      ...new Set(
        engine.edges
          .targets(
            ns,
            [...full.values()].map((data) => ({ data })),
          )
          .flatMap((x) => x.ids),
      ),
    ];
    const live = await rowsAt(q, to, held);
    const gone = new Set(held.filter((h) => !live.get(h)?.id));
    const fixed = (d: unknown) =>
      engine.edges
        .edgesOf(ns)
        .filter((e) => e.on !== 'restrict')
        .reduce(
          repair((v) => gone.has(v) || gone.has(v?.row)),
          d,
        );
    const [sa, sb, computed] = [
      await shown(from, shape.length || !f ? ns : f.nodes, a),
      await shown(to, ns, b),
      derived(ns),
    ];
    const originOf = (uid: string, p: Path) => {
      const traceable = forward && aligned;
      if (!traceable) return 'unknown';
      if (computed.some((k) => underPattern(p, k))) return 'formula';
      const now = valueAt(b.get(uid), p);
      if (same(valueAt(full.get(uid), p), now)) return 'migration';
      return same(valueAt(fixed(full.get(uid)), p), now) ? 'removal' : 'authored';
    };
    return rs.flatMap((r) => {
      const ps = points(a.get(r.uid), b.get(r.uid), unitIn(engine.edges, ns));
      const note = !same(r.from_note ?? null, r.to_note ?? null);
      const unchanged = !ps.length && r.from_id === r.to_id && !note;
      if (unchanged) return [];
      return [
        {
          key: `${r.tbl}.${r.uid}`,
          table: (t ?? f)!.name,
          id: r.to_id ?? r.from_id,
          ...changeOf(r),
          fields: ps.map((p) => ({
            path: p.path,
            ...('before' in p ? { before: valueAt(sa.get(r.uid), p.path) } : {}),
            ...('after' in p ? { after: valueAt(sb.get(r.uid), p.path) } : {}),
            origin: originOf(r.uid, p.path),
          })),
          ...(note ? { note: { before: r.from_note ?? null, after: r.to_note ?? null } } : {}),
        },
      ];
    });
  }

  // The entries of a batch of candidates, in candidate order, each with the position just past its candidate.
  async function found(pos: Position, cs: Candidate[]) {
    const listed = cs.filter((c) => c.newest);
    const rs = await changedPage(q, from, to, listed);
    const byKey = new Map<string, any>();
    for (const u of new Set(rs.map((r) => r.tbl)))
      for (const e of await entries(
        u,
        rs.filter((r) => r.tbl === u),
      ))
        byKey.set(e.key, e);
    return listed.flatMap((c) =>
      byKey.has(`${c.tbl}.${c.uid}`) ? [{ ...byKey.get(`${c.tbl}.${c.uid}`), at: past(pos, c) }] : [],
    );
  }

  // Candidates in the order of an index, in batches until one entry more than `limit`, the end, or 20 × limit candidates
  // examined: a page holds up to `limit` entries and may be short, even empty, while `next` is present.
  const [ranges, sided] = [await changeRanges(q, from, to), await oneSided(q, from, to)];
  const skip = sided.map((t) => t.tbl);
  const batchAt = async (p: Position, size: number) => {
    if (p.pass === ONE_SIDED) return oneSidedRows(q, sided, { after: p.after, tbls, n: size });
    const range = ranges.find((r) => r.ancestor === p.ancestor);
    return range ? candidates(q, { from, to }, range, { pass: p.pass, after: p.after, tbls, skip, n: size }) : [];
  };
  const budget = 20 * limit;
  const out: { key: string; at: Position }[] = [];
  let pos: Position | null = o.after ? JSON.parse(o.after) : firstOf(ranges, sided);
  for (let examined = 0; pos && out.length <= limit && examined < budget;) {
    const size = Math.min(budget - examined, batch(limit + 1 - out.length, examined, out.length));
    const cs = await batchAt(pos, size);
    examined += cs.length;
    out.push(...(await found(pos, cs)));
    pos = cs.length === size ? past(pos, cs.at(-1)!) : following(ranges, sided, pos);
  }
  const page = out.slice(0, limit);
  const next = out.length > limit ? page.at(-1)!.at : pos;
  return { items: page.map(({ key: _, at: __, ...e }) => e), ...(next ? { next: JSON.stringify(next) } : {}) };
}

// The rows that differ between two points (net), or (`summary`) their counts; the same field by field (`comparePoints`);
// each in one snapshot.
export function diff(db: pg.Pool, s: Scope, from: At, to: At, o: { summary?: boolean } = {}) {
  const read = o.summary ? summary : diffRows;
  return transaction(db, async (c) => read(c, await point(c, s, from), await point(c, s, to)), SNAPSHOT);
}
// Counts by kind of the rows the diff lists, per table (with the table's own change, if any: `replaced` when one table of
// that name went and another came) and in total.
async function summary(q: Q, from: Point, to: Point): Promise<DiffSummary> {
  const none = () => ({ added: 0, removed: 0, changed: 0 });
  const out: DiffSummary = { total: none(), tables: {} };
  for (const { table, own, kind, n } of await changeCounts(q, from, to)) {
    const counts = (out.tables[table] ??= none());
    if (own) counts.table = counts.table && counts.table !== kind ? 'replaced' : kind;
    else {
      counts[kind] += n;
      out.total[kind] += n;
    }
  }
  return out;
}
export const compare = (engine: Uses, s: Scope, from: At, to: At, o?: CompareOptions) =>
  transaction(
    engine.db,
    async (c) => comparePoints(engine, c, await point(c, s, from), await point(c, s, to), o),
    SNAPSHOT_FNS,
  );
// The versions of a table's rows, or of one row (store/history.ts); the revisions of a branch: pages, `next` the last rev.
export async function historyAt(db: pg.Pool, s: Scope, at: At, name: string, o: HistoryOptions = {}) {
  tableOnly(name);
  return snapshot(db, s, at, async (q, p) => {
    const draft = String(p.rev); // the cursor after the Draft's entry (its rev is null)
    const read = (n: number) => history(q, p, name, n, o);
    return readPage(o.limit, read, (e) => e.rev ?? draft);
  });
}
export async function revisionsOf(db: pg.Pool, s: Scope, branch: string, o: Paging = {}) {
  const read = (n: number) => revisions(db, s, branch, n, o);
  return readPage(o.limit, read, (r) => r.rev);
}
