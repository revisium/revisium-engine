import { isDeepStrictEqual as same } from 'node:util';
import type { Sql } from 'sql-template-tag';
import type { Ctx, Found, Holder } from '../../runtime/plugin-host/index.ts';
import type { Edge } from './edges.ts';
import type { Write } from './hooks/types.ts';
import { heldIn } from './repaired.ts';
import { repair, type Holds } from './repair.ts';

// Values asked about removal at once: the rows' values are in memory already, the answer at most this many uids.
const BATCH = 1000;
const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The rows a job repairs, read by uid (one still there), each written once per table in their order, against the
// removed rows (`gone`) its references hold. Returns the uids of the rows written.
export async function writeHolders(write: Write, ctx: Ctx, holders: Holder[], fix: { es: Edge[]; gone: Sql }) {
  const byUid = new Map((await ctx.store.byUid(holders.map((h) => h.uid))).map((r) => [r.uid, r]));
  const there = holders.flatMap((h) => rowOf(byUid, h));
  const holds = heldIn(await removedHeld(ctx, fix, there));
  const written: string[] = [];
  for (const name of new Set(there.map((h) => h.name))) {
    const rows = there
      .filter((h) => h.name === name)
      .map(({ r }) => ({ r, data: repairedAt(fix.es, name, holds, r.data) }));
    const changed = rows.filter(({ r, data }) => !same(r.data, data));
    if (changed.length) {
      await write(ctx, [{ name, rows: changed.map(({ r, data }) => ({ id: r.id, uid: r.uid, data })) }]);
      written.push(...changed.map(({ r }) => r.uid));
    }
  }

  return written;
}

function rowOf(byUid: Map<string, Found>, h: Holder) {
  const r = byUid.get(h.uid);
  if (!r || r.id === null) {
    return [];
  }

  return [{ name: h.table, r }];
}

const repairedAt = (es: Edge[], name: string, holds: Holds, data: unknown) =>
  es.filter((f) => f.table === name).reduce(repair(holds), data);

// The uids the rows' references hold that are removed, asked `BATCH` at a time.
async function removedHeld(ctx: Ctx, fix: { es: Edge[]; gone: Sql }, there: { name: string; r: Found }[]) {
  const values = new Set<string>();
  const seen: Holds = (v) => {
    for (const x of [v, v?.row]) {
      if (typeof x === 'string' && UID.test(x)) {
        values.add(x);
      }
    }
    return false;
  };
  for (const { name, r } of there) {
    repairedAt(fix.es, name, seen, r.data);
  }
  const all = [...values];
  const removed: string[] = [];
  for (let i = 0; i < all.length; i += BATCH) {
    removed.push(...(await ctx.store.removedAmong(fix.gone, all.slice(i, i + BATCH))));
  }

  return removed;
}
