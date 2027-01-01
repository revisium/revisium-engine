import type { Ctx, Plugin, ReadEdge } from '../../runtime/plugin-host/index.ts';
import { readEdges, uidByName } from './edges.ts';
import type { Changed, Probe, Source } from './types.ts';

// Uids by table; null: too many to find.
type Found = Map<string, Set<string> | null>;

type Reading = { ctx: Ctx; uidOf: (name: string) => string; changed: Changed[]; cap?: number };

// The rows (uids, by table) whose computed fields read these changed rows of the source table (old and new data).
export async function dependants(plugins: Plugin[], ctx: Ctx, { table, changed }: Source, { cap, edges }: Probe = {}) {
  const found = collector(cap);
  const reading = { ctx, uidOf: uidByName(await ctx.tables()), changed, cap };
  for (const u of edges ?? (await readEdges(plugins, ctx))) {
    if (u.back?.table === table) {
      found.add(
        u.table,
        changed.map((r) => r.data?.[u.back!.link]),
      );
    }
    for (const last of hopsInto(u, table)) {
      const { ids, many } = await readingRows(reading, u.hops, last);
      found.add(u.table, ids, many);
    }
  }

  return found.out;
}

function collector(cap?: number) {
  const out: Found = new Map();
  const add = (t: string, ids: unknown[], many = false) => {
    const known = out.get(t);
    if (known === null) {
      return; // too many already
    }
    const ofTable = known ?? new Set<string>();
    for (const id of ids.filter((x) => typeof x === 'string')) {
      ofTable.add(id);
    }
    const tooMany = many || (!!cap && ofTable.size >= cap);
    if (tooMany) {
      out.set(t, null);
    } else if (ofTable.size) {
      out.set(t, ofTable);
    }
  };

  return { out, add };
}

const hopsInto = (u: ReadEdge, table: string) => u.hops.flatMap((h, i) => (h.to === table ? [i] : []));

// Back along the hops from hop `last` to the rows of the reading table; `many`: a hop found `cap` rows or more.
async function readingRows({ ctx, uidOf, changed, cap }: Reading, hops: ReadEdge['hops'], last: number) {
  let ids: unknown[] = changed.map((r) => r.uid);
  let many = false;
  for (let j = last; j >= 0 && ids.length; j--) {
    const found = await ctx.store.byValue(uidOf(hops[j].from), [hops[j].path], ids.map(String), cap);
    ids = found.map((v) => v.uid);
    many ||= cap !== undefined && ids.length >= cap;
  }

  return { ids, many };
}
