// Links in the model (builtin:Link with `to` alone: the default policy): a link value is stored as the target row's uid and read
// as the id it has at the reader's point; never dangling: a write naming a missing row is `dangling_ref`, a removal that
// would leave a link to nothing is `in_use` (the referrers). Policies, pairs, table and field references: chains.
import type { Sel } from '../dsl/actions.ts';
import { refuse, type MRow, type MTable, type Model, type Snap } from './state.ts';

type Path = string[];
type Visit = (target: string, v: unknown, path: Path, at: Path) => unknown;
// The value with every link occurrence replaced by `f`'s result (path as Backlink.path, '*' = every item; at: concrete).
function mapLinks(doc: any, v: any, f: Visit, path: Path = [], at: Path = []): unknown {
  if (v === null || v === undefined || !doc) return v;
  if (typeof doc['x-link'] === 'string') return f(doc['x-link'], v, path, at);
  if (Array.isArray(v)) return v.map((x, i) => mapLinks(doc.items, x, f, [...path, '*'], [...at, String(i)]));
  if (typeof v !== 'object' || !doc.properties) return v;
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => [k, mapLinks(doc.properties[k], x, f, [...path, k], [...at, k])]),
  );
}
const hasLinks = (t: MTable) => JSON.stringify(t.doc).includes('"builtin:Link"');
const rowsOf = (s: Snap, table: string) => [...s.values()].find((t) => t.name === table && !t.def)?.rows;

export function links(m: Model) {
  const docOf = (s: Snap, t: MTable) => m.resolved(s, t.doc);
  // Each occurrence of a row's links: the target uid, its table, the field path and the concrete path.
  const occurrences = (s: Snap, t: MTable, r: MRow) => {
    const out: { target: string; uid: unknown; path: Path; at: Path }[] = [];
    if (hasLinks(t)) mapLinks(docOf(s, t), r.data, (target, uid, path, at) => out.push({ target, uid, path, at }));
    return out;
  };
  return {
    // ids → uids at `s`; a missing target refuses the write
    encode(s: Snap, t: MTable, data: unknown): unknown {
      if (!hasLinks(t)) return data;
      const missing: Sel[] = [];
      const out = mapLinks(docOf(s, t), data, (target, id) => {
        if (typeof id !== 'string') return id; // not an id: the schema refuses it
        const row = [...(rowsOf(s, target)?.values() ?? [])].find((r) => r.id === id);
        if (!row) missing.push({ table: target, id: id as string });
        return row?.uid;
      });
      if (missing.length) {
        m.tag('dangling link refused');
        refuse('dangling_ref', missing);
      }
      return out;
    },
    // uids → the ids they have at `s`
    project: (s: Snap, t: MTable, data: unknown): unknown =>
      hasLinks(t) ? mapLinks(docOf(s, t), data, (target, uid) => rowsOf(s, target)?.get(uid as number)?.id) : data,
    // After a removal: rows still linking to a row `s` no longer has refuse it (in_use, the referrers).
    removable(s: Snap) {
      const referrers: Sel[] = [];
      for (const t of s.values())
        for (const r of t.rows.values())
          if (occurrences(s, t, r).some((o) => !rowsOf(s, o.target)?.has(o.uid as number)))
            referrers.push({ table: t.name, id: r.id });
      if (referrers.length) {
        m.tag('linked row removal refused');
        refuse('in_use', referrers);
      }
    },
    // backlinks: one entry per referring row and path, by table, id, path; counts per table and path
    backlinks(s: Snap, table: string, id: string) {
      const target = [...(rowsOf(s, table) ?? refuse('not_found')).values()].find((r) => r.id === id);
      const out = new Map<string, { table: string; id: string; path: Path }>();
      for (const t of s.values())
        for (const r of t.rows.values())
          for (const o of occurrences(s, t, r))
            if (o.target === table && o.uid === target?.uid)
              out.set(`${t.name} ${r.id} ${o.path.join('.')}`, { table: t.name, id: r.id, path: o.path });
      return [...out.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, x]) => x);
    },
    linksFrom(s: Snap, t: MTable, id: string) {
      const r = [...t.rows.values()].find((x) => x.id === id);
      return (r ? occurrences(s, t, r) : [])
        .map((o) => ({ path: o.at, table: o.target, id: rowsOf(s, o.target)?.get(o.uid as number)?.id }))
        .sort((a, b) => (JSON.stringify(a.path) < JSON.stringify(b.path) ? -1 : 1));
    },
  };
}
