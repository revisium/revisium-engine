import { isDeepStrictEqual as same } from 'node:util';
import type { Sql } from 'sql-template-tag';
import type { Ctx, Found, Holder } from '../../../runtime/plugin-host/index.ts';
import type { Edge } from '../edges.ts';
import type { Write } from '../hooks/types.ts';
import { heldIn } from './write-repaired.ts';
import { repair, type Holds } from '../repair.ts';

// Values asked about removal at once: the rows' values are in memory already, the answer at most this many uids.
const BATCH = 1000;
const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The removed rows: a statement of their uids, asked in batches; `among`, their uids themselves (a replay's own).
export type Gone = { sql: Sql; among?: string[] };

// The rows a job repairs, per table in their order: read by uid just before the table's write (after the hooks of the
// one before), repaired from their current values against the removed rows they hold, written once. Returns the uids
// storage wrote.
export async function writeHolders(write: Write, ctx: Ctx, holders: Holder[], fix: { es: Edge[]; gone: Gone }) {
  const wrote: string[] = [];
  for (const name of new Set(holders.map((h) => h.table))) {
    const rows = await currentRows(
      ctx,
      holders.filter((h) => h.table === name),
    );
    const es = fix.es.filter((f) => f.table === name);
    const holds = heldIn(fix.gone.among ?? (await removedHeld(ctx, fix.gone.sql, es, rows)));
    const changed = rows
      .map((r) => ({ r, data: es.reduce(repair(holds), r.data) }))
      .filter((x) => !same(x.r.data, x.data));
    if (changed.length) {
      wrote.push(
        ...(await write(ctx, [{ name, rows: changed.map(({ r, data }) => ({ id: r.id, uid: r.uid, data })) }])),
      );
    }
  }

  return wrote;
}

// The holders still there, in their order, as stored now.
async function currentRows(ctx: Ctx, holders: Holder[]): Promise<Found[]> {
  const byUid = new Map((await ctx.store.byUid(holders.map((h) => h.uid))).map((r) => [r.uid, r]));

  return holders.flatMap((h) => {
    const r = byUid.get(h.uid);
    return r && r.id !== null ? [r] : [];
  });
}

// The uids the rows' references hold that are removed, asked `BATCH` at a time.
async function removedHeld(ctx: Ctx, gone: Sql, es: Edge[], rows: Found[]) {
  const values = new Set<string>();
  const seen: Holds = (v) => {
    for (const x of [v, v?.row]) {
      if (typeof x === 'string' && UID.test(x)) {
        values.add(x);
      }
    }
    return false;
  };
  const collect = repair(seen);
  for (const r of rows) {
    let data = r.data;
    for (const e of es) {
      data = collect(data, e);
    }
  }
  const all = [...values];
  const removed: string[] = [];
  for (let i = 0; i < all.length; i += BATCH) {
    removed.push(...(await ctx.store.removedAmong(gone, all.slice(i, i + BATCH))));
  }

  return removed;
}
