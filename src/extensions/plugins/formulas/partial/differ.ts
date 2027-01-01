import { isDeepStrictEqual as same } from 'node:util';
import type { Cache } from '../rows/fetch.ts';

type Fetched = { uid: string; tbl: string; id: string; data: unknown };

// The rows read on either side whose data differ between the sides (a row may be named more than once).
export function differing(here: Cache, there: Cache): Fetched[] {
  const out: Fetched[] = [];
  for (const k of new Set([...here.keys(), ...there.keys()])) {
    for (const v of [...listed(here, k), ...listed(there, k)]) {
      if (!same(dataOf(here, k, v.uid), dataOf(there, k, v.uid))) {
        out.push(v);
      }
    }
  }

  return out;
}

// What a key holds: the referrers (their key is a JSON array) or the linked row, if any.
function listed(m: Cache, k: string): Fetched[] {
  return k.startsWith('[') ? (m.get(k) ?? []) : [m.get(k)].filter(Boolean);
}

function dataOf(m: Cache, k: string, uid: string): unknown {
  return listed(m, k).find((x) => x.uid === uid)?.data;
}
