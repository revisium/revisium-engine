// The write path: every change of a Draft (rows, a row, a table, a schema), in a user's transaction or in a job. The job
// (`ctx.job`) is its mode, a parameter here and never a plugin's concern. A logical row goes prepare (plugins `prepare`)
// → validate → before (plugins `before`) → persist → after (plugins `after`), here only: `stage` takes the parts of a
// change up to the persistence and returns their events; `verify` runs the `after` hooks on events; `write` is both.
// Callers choose only when they verify: a batch after all its tables, a merge after its catalog, rows and removals
// (merge-apply), `replace` its removals before its rows, a bulk removal in a later pass at G (the bulk kind).
// Rows reach it as stored (authored names are encoded before: features/rows/authored.ts writeAuthored). One-event changes (a rename, a table, a
// schema) go `persist` → `verify`, or `around`.
// Raw writers, sanctioned: the migration's `copy` and the import's load, encode and unstage write rows at G in SQL, and
// a derive pass through this path follows each; a partial commit or revert moves versions, it writes no row; catalog
// rows go through `writeCatalog` (features/schema/catalog.ts), with the hooks of their caller.
// In a job nothing is locked (it writes only its own generation); dependants it finds are recomputed before its switch.
import { isDeepStrictEqual as same } from 'node:util';
import type { ValidateFunction } from 'ajv';
import type { Select } from '../../foundation/types/types.ts';
import type { Ctx, Event, Found, Plugin } from '../../runtime/plugin-host/plugin.ts';
import type { Node } from '../../foundation/schema-model/tree.ts';
import { removeAt } from '../../runtime/generations/store/generation.ts';
import { noted } from '../../versioning/calls/store/requests.ts';
import { rowsRefused } from '../../foundation/kit/data.ts';
import { putRows } from '../../versioning/versions/store/versions.ts';
import { lockBranchKeys, lockRowKeys } from '../../foundation/db/store/locks.ts';
import type { Point, Put, Q } from '../../foundation/db/store.ts';

export const BULK = 500; // a change locking more keys than this takes one branch-wide lock instead

type Table = { uid: string; schema: object; nodes: Node[]; check: ValidateFunction };
type Rows = Extract<Event, { kind: 'rows' }>;
// One table's part of a change, rows as stored: `rows` to write (with `was`, the rows as stored by uid: only those that
// differ), `gone` to remove; `t`: the table, when the caller has it.
export type Part = { name: string; t?: Table; rows?: Put[]; was?: Put[]; gone?: Found[] };
// `all`: every valid row reaches the hooks, not only those written; `bad`: a preview lists invalid rows there and leaves
// them out; `event`: what the rows event says besides the rows; `view`: the context plugins prepare in (a batch: its
// pending rows); `together`: a table's removals are verified as one event (`before`: all of them), not one per row.
export type WriteOpts = { all?: boolean; bad?: Select[]; event?: Partial<Rows>; view?: Ctx; together?: boolean };

// The removals of table `name` as one event: a removal policy meets survivors only, each repaired against all of them.
export const removedTogether = (name: string, rows: { uid: string; id: string; data: unknown }[]): Event => ({
  kind: 'row',
  table: name,
  id: rows[0].id,
  to: null,
  before: rows,
});

// A row equal to its stored form (data and note) is not written again.
const unchangedFrom = (stored: Put | undefined, r: Put) =>
  stored !== undefined && same([r.data, r.note ?? null], [stored.data, stored.note ?? null]);

export function writePath(plugins: Plugin[], tableOf: (q: Q, p: Point, name: string) => Promise<Table>) {
  // The rows that match the schema (one validation per row); the others refuse (invalid_data, first 10), or are listed in
  // `bad` (a preview).
  function validate<R extends { id: string; data: unknown }>(
    check: ValidateFunction,
    table: string,
    rows: R[],
    bad?: Select[],
  ): R[] {
    const ok = rows.map((r) => check(r.data));
    const wrong = rows.filter((_, i) => !ok[i]).map((r) => ({ table, id: r.id }));
    const refused = wrong.length > 0 && !bad;
    if (refused) throw rowsRefused('invalid_data', 'rows do not match the schema', wrong);
    bad?.push(...wrong);
    return rows.filter((_, i) => ok[i]);
  }

  async function prepare<E extends Event>(ctx: Ctx, e: E): Promise<E> {
    for (const p of plugins) await p.prepare?.(ctx, e);
    return e;
  }

  // Rows of table `name` prepared by the plugins, then validated: the rows event and its valid rows.
  async function prepareRows(ctx: Ctx, t: Table, name: string, rows: Put[], o: WriteOpts = {}) {
    const e = await prepare(o.view ?? ctx, {
      kind: 'rows' as const,
      table: name,
      schema: t.schema,
      nodes: t.nodes,
      rows,
      ...o.event,
    });
    return { e, valid: validate(t.check, name, e.rows, o.bad) };
  }

  // Plugins `before` (locks), then the write of one event.
  async function persist<T>(ctx: Ctx, e: Event, save: () => Promise<T>): Promise<T> {
    for (const p of plugins) await p.before?.(ctx, e);
    return save();
  }

  // Plugins `after` of each event, in order: on the fresh state, they verify (throw = roll back) or follow up.
  async function verify(ctx: Ctx, events: Event[]) {
    for (const e of events) for (const p of plugins) await p.after?.(ctx, e);
  }

  async function around<T>(ctx: Ctx, e: Event, save: () => Promise<T>): Promise<T> {
    const out = await persist(ctx, e, save);
    await verify(ctx, [e]);
    return out;
  }

  // The parts up to their persistence: every removal (one event per row), then every table's rows; a table whose rows all
  // equal `was` is not staged. Returns the events to verify and the number of rows written.
  async function stage(ctx: Ctx, parts: Part[], o: WriteOpts = {}) {
    const events: Event[] = [];
    let written = 0;
    for (const { name, gone = [] } of parts) {
      const each = gone.map((r) => ({ kind: 'row' as const, table: name, id: r.id, to: null }));
      for (const [i, r] of gone.entries()) await persist(ctx, each[i], () => removeAt(ctx.q, ctx.p, r.tbl, r.uid));
      const uids = gone.map((r) => r.uid);
      if (uids.length)
        noted('rows', () => ({ branch: ctx.p.branch, table: gone[0].tbl, uids, n: uids.length, op: 'remove' }));
      if (!o.together) events.push(...each);
      else if (gone.length) events.push(removedTogether(name, gone));
    }
    for (const { name, t: known, rows, was: stored } of parts) {
      if (!rows) continue;
      const t = known ?? (await tableOf(ctx.q, ctx.p, name));
      const { e, valid } = await prepareRows(ctx, t, name, rows, o);
      const storedByUid = new Map(stored?.map((w) => [w.uid, w]));
      const differs = (r: Put) => !unchangedFrom(storedByUid.get(r.uid!), r);
      const out = valid.filter(differs);
      const ev = { ...e, rows: o.all ? valid : out };
      written += out.length;
      const tableUnchanged = ev.rows.length === 0 && stored !== undefined;
      if (tableUnchanged) continue;
      await persist(ctx, ev, () => putRows(ctx.q, ctx.p, t.uid, out));
      events.push(ev);
    }
    return { events, written };
  }

  // The parts staged, then verified (put, putMany, a plugin's ctx.write, a recompute, a batch). Returns the rows written.
  async function write(ctx: Ctx, parts: Part[], o: WriteOpts = {}) {
    const { events, written } = await stage(ctx, parts, o);
    await verify(ctx, events);
    return written;
  }

  // Stored rows of tables → their new form (`out[i]`; null = removed): all removals staged, then verified per table as one
  // event (`staged`: the caller verifies them later), then the other rows through `write`. Returns the rows removed and written.
  // Every many-row change ends here (jobs, rows.ts).
  async function replace(
    ctx: Ctx,
    parts: { name: string; was: Found[]; out: (Put | null)[] }[],
    o: WriteOpts & { staged?: boolean } = {},
  ) {
    const removed = await stage(
      ctx,
      parts.map((x) => ({ name: x.name, gone: x.was.filter((_, i) => !x.out[i]) })),
      { together: true },
    );
    if (!o.staged) await verify(ctx, removed.events);
    let written = parts.reduce((n, x) => n + x.out.filter((r) => !r).length, 0);
    for (const { name, was, out } of parts)
      if (out.some((r) => r)) written += await write(ctx, [{ name, was, rows: out.filter((r): r is Put => !!r) }], o);
    return written;
  }

  // Advisory locks for this transaction: the branch (shared, or exclusive for more than BULK keys), then each key in hash
  // order, so writers never wait on each other in a cycle.
  async function lock(ctx: Ctx, keys: string[] | null, exclusive = false) {
    if (ctx.job) return;
    const bulk = !keys || keys.length > BULK;
    await lockBranchKeys(ctx.q, ctx.p.branch, bulk);
    const eachKey = !bulk && keys!.length > 0;
    if (eachKey) await lockRowKeys(ctx.q, ctx.p.branch, keys!, exclusive);
  }

  return { prepare, prepareRows, persist, verify, around, stage, write, replace, lock };
}
export type WritePath = ReturnType<typeof writePath>;
