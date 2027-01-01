import { isDeepStrictEqual as same } from 'node:util';
import { failedRead } from '@revisium/formula';
import { SYS, plain, type Ctx } from '../../../contract.ts';
import type { Mark } from '../compile/types.ts';
import { KEYWORD } from '../model/kind.ts';
import { tableOf, type World } from '../model/tables-at-point.ts';
import { compareValues } from './order.ts';

export const CAP = 1_000; // at most 1,000 referrers a row; more: the read fails, never a part of them

type Fetched = Awaited<ReturnType<Ctx['store']['byUid']>>[number];

// The key of the referrers of row `uid` through link `link` of table `table`, among the fetched rows.
export function backKey(table: string, link: string, uid: string): string {
  return JSON.stringify([table, link, uid]);
}

// A fetched row as the library is given it: its data with a failedRead at each place its note lists and its id in its
// system id fields.
export function rowData(w: World, table: string, g: Fetched | undefined): unknown {
  if (!g) {
    return null;
  }
  const data = structuredClone(g.data);
  for (const e of failuresOf(g)) {
    setAt(data, e.path, failedRead({ reason: e.reason }));
  }
  for (const n of tableOf(w, table).nodes) {
    if (n.path && !n.path.includes('*') && n.schema[SYS] === 'id') {
      setAt(data, n.path, g.id);
    }
  }

  return data;
}

function setAt(data: unknown, keys: (string | number)[], v: unknown) {
  const o = keys.slice(0, -1).reduce((x: any, k) => x?.[k], data);
  if (plain(o) || Array.isArray(o)) {
    (o as any)[keys.at(-1)!] = v;
  }
}

// The referrers in creation order (created, then uid), or by the field asked for (rows without a value first, equal
// ones in creation order); more than CAP fail the read.
export function referrersData(w: World, m: Extract<Mark, { back: string }>, rows: Fetched[]): unknown {
  if (rows.length > CAP) {
    return failedRead({ reason: 'limit', cap: CAP });
  }
  const seen = rows.map((g) => seenAs(w, m, g));
  seen.sort(
    (a, b) => compareValues(a.key, b.key) || compareValues(a.created, b.created) || compareValues(a.uid, b.uid),
  );

  return seen.map((r) => r.data);
}

// A referrer as the formula sees it, with its sort key: the value read there (a system id filled, a failed field none).
function seenAs(w: World, m: Extract<Mark, { back: string }>, g: Fetched) {
  const data = rowData(w, m.back, g) as Record<string, unknown> | null;
  const key = m.sort === undefined || failedAt(g, [m.sort]) ? undefined : data?.[m.sort];

  return { data, key, created: g.created, uid: g.uid };
}

function failedAt(g: Fetched, keys: (string | number)[]): boolean {
  return failuresOf(g).some((e) => same(e.path, keys));
}

function failuresOf(g: Fetched): { path: (string | number)[]; reason: string }[] {
  return g.note?.[KEYWORD]?.errors ?? [];
}
