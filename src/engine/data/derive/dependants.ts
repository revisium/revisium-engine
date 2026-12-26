// Derived values follow their sources. A read edge is a field computed from rows reached through value edges (a plugin's
// `reads`: cross-row formulas): the rows whose computed fields read changed rows are its dependants, recomputed through
// the write path in the writing transaction (up to PROBE found); more, by a recompute job that reads their table once.
import type { Ctx, Plugin, ReadEdge } from '../../runtime/plugin-host/plugin.ts';
import type { Kind } from '../../runtime/jobs/jobs.ts';
import { enqueue } from '../../runtime/jobs/control.ts';
import { owe, settle } from '../../runtime/jobs/store/jobs.ts';
import type { Point, Q } from '../../foundation/db/index.ts';
import { later } from '../../runtime/generations/store/generation.ts';
import type { writePath } from '../rows/write.ts';

export const PROBE = 500; // dependants handled in the writing transaction; more = a job

type Changed = { uid?: string; id: string; data: any };
export type Write = ReturnType<typeof writePath>['write'];
export type Tables = { table(q: Q, p: Point, name: string): Promise<{ uid: string }> };

export function derivation(plugins: Plugin[], write: Write, lookup: Tables) {
  // Read edges of the tables at the point, and the rows (uids, by table) whose computed fields read these changed rows of
  // `table` (old and new data); `names`: only the reads that observe ids (a rename). With `cap`, a table with `cap`
  // dependants or more (or a hop that reached `cap`) is null: many.
  // oxlint-disable-next-line typescript/await-thenable -- a plugin without `reads` gives [] (Promise.all takes plain values)
  const readEdges = async (ctx: Ctx) => (await Promise.all(plugins.map((p) => p.reads?.(ctx) ?? []))).flat();
  async function dependants(ctx: Ctx, table: string, changed: Changed[], cap?: number, edges?: ReadEdge[]) {
    const out = new Map<string, Set<string> | null>();
    const tables = await ctx.tables();
    const uid = (name: string) => tables.find((t) => t.name === name)!.uid;
    const add = (t: string, ids: unknown[], many = false) => {
      const known = out.get(t);
      if (known === null) return; // too many already
      const found = known ?? new Set<string>();
      for (const id of ids) if (typeof id === 'string') found.add(id);
      const tooMany = many || (!!cap && found.size >= cap);
      if (tooMany) out.set(t, null);
      else if (found.size) out.set(t, found);
    };
    // Back along the hops from hop `last` to the rows of the reading table; `many`: a hop found `cap` rows or more.
    const readingRows = async (hops: ReadEdge['hops'], last: number) => {
      let ids: unknown[] = changed.map((r) => r.uid);
      let many = false;
      for (let j = last; j >= 0; j--) {
        if (!ids.length) break;
        const found = await ctx.store.byValue(uid(hops[j].from), [hops[j].path], ids.map(String), cap);
        ids = found.map((v) => v.uid);
        many ||= cap !== undefined && ids.length >= cap;
      }
      return { ids, many };
    };
    for (const u of edges ?? (await readEdges(ctx))) {
      if (u.back?.table === table)
        add(
          u.table,
          changed.map((r) => r.data?.[u.back!.link]),
        );
      const hopsIntoTable = u.hops.flatMap((h, i) => (h.to === table ? [i] : []));
      for (const last of hopsIntoTable) {
        const { ids, many } = await readingRows(u.hops, last);
        add(u.table, ids, many);
      }
    }
    return out;
  }
  // `name` and every table that reads it, directly or through others: stale while its recompute is pending.
  const reads = (u: ReadEdge, name: string) => u.back?.table === name || u.hops.some((h) => h.to === name);
  const readers = (edges: ReadEdge[], name: string, out = new Set([name])): Set<string> => {
    for (const u of edges) {
      const newReader = !out.has(u.table) && reads(u, name);
      if (!newReader) continue;
      out.add(u.table);
      readers(edges, u.table, out);
    }
    return out;
  };
  // Rows of table `name` (uids; null = too many to find) whose derived values must follow a change: rewritten through the
  // write path now (written when they change), or by a recompute job (`stale`: the tables it leaves stale); in a job, before its switch.
  async function recompute(ctx: Ctx, name: string, uids: string[] | null, stale: string[]) {
    const t = await lookup.table(ctx.q, ctx.p, name);
    if (ctx.job) await later(ctx.q, ctx.job.id, ctx.p, t.uid, uids);
    else if (!uids)
      await enqueue(ctx.q, ctx.p.branch, { kind: 'recompute', key: name, tables: stale, args: { table: name } });
    else {
      const rows = (await ctx.store.byUid(uids)).filter((r) => r.tbl === t.uid);
      await write(ctx, [{ name, rows, was: rows }]);
    }
  }
  // Dependants of changed rows, recomputed through the write path (up to PROBE found; more: their table, by a recompute job).
  async function propagate(ctx: Ctx, table: string, changed: Changed[], names = false) {
    const all = await readEdges(ctx);
    const edges = names ? all.filter((u) => u.name) : all;
    const tables = edges.length ? await ctx.tables() : [];
    for (const [name, ids] of await dependants(ctx, table, changed, PROBE + 1, edges)) {
      const stale = [...readers(edges, name)].map((n) => tables.find((t) => t.name === n)!.uid);
      await recompute(ctx, name, ids && [...ids], stale);
    }
  }
  return { readEdges, dependants, propagate };
}
export type Derivation = ReturnType<typeof derivation>;

// A pass that reads table `name` once through the write path (a job's derive step).
export const derivePass = async (base: Tables, ctx: Ctx, name: string) => ({
  tbl: (await base.table(ctx.q, ctx.p, name)).uid,
  name,
  step: 'derive' as const,
});

// Every row of a table through the plugins' `prepare` (formulas recompute), written when it changes: the dependants of a
// change too many to recompute inline.
// Not cancellable (its cause is written). Failed: the Draft owes its tables (`stale`, commit refused) until a recompute of
// them switches or the Draft is reverted.
export const derive = (base: Tables): Kind => ({
  start: async (ctx, job) => ({ passes: [await derivePass(base, ctx, job.args.table)] }),
  async failed(q, job) {
    await owe(q, job.branch, job.tables);
  },
  async switched(q, job) {
    await settle(q, job.branch, job.tables);
  },
});
