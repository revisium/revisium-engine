import type { Ctx } from '../../../contract.ts';
import type { Mark } from '../compile/types.ts';
import { tableOf, type World } from '../model/tables-at-point.ts';
import { CAP, backKey } from './library-input.ts';

export type Cache = Map<string, any>; // fetched rows: uid -> row (undefined: none), [table, link, uid] -> referrers
export type Lack = Mark & { uid?: string };

type Back = { table: string; link: string; uids: string[] };

// One query for all the linked rows lacking (by uid), one for each backlink (by the link index), at most CAP + 1 a row.
export async function fetchInto(ctx: Ctx, w: World, cache: Cache, lacking: Map<string, Lack>) {
  await fetchLinked(ctx, cache, lacking);
  for (const b of backsOf(cache, lacking).values()) {
    for (const v of await ctx.store.referring(tableOf(w, b.table).uid, b.link, b.uids, CAP + 1)) {
      cache.get(backKey(b.table, b.link, String(v.data[b.link])))!.push(v);
    }
  }
}

async function fetchLinked(ctx: Ctx, cache: Cache, lacking: Map<string, Lack>) {
  const linked = [...lacking].filter(([, m]) => 'to' in m).map(([uid]) => uid);
  for (const uid of linked) {
    cache.set(uid, undefined); // absent unless found
  }
  if (linked.length) {
    for (const g of await ctx.store.byUid(linked)) {
      cache.set(g.uid, g);
    }
  }
}

// The lacking referrers grouped by their link, each with an empty list to fill.
function backsOf(cache: Cache, lacking: Map<string, Lack>): Map<string, Back> {
  const backs = new Map<string, Back>();
  for (const [key, m] of lacking) {
    if (!('back' in m)) {
      continue;
    }
    const group = `${m.back}.${m.link}`;
    if (!backs.has(group)) {
      backs.set(group, { table: m.back, link: m.link, uids: [] });
    }
    backs.get(group)!.uids.push(m.uid ?? '');
    cache.set(key, []);
  }

  return backs;
}
