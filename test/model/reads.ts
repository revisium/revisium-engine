// Reads of the model, in the normalised forms the runner compares (versions as tokens, revisions as model revisions), and
// the dispatch of an action to the model.
import { READS, type Act, type Point } from '../dsl/actions.ts';
import { links } from './links.ts';
import { partial } from './partial.ts';
import { readToken, rowWrites } from './rows.ts';
import { schemaWrites, versioned } from './schema.ts';
import { Blind, canon, refuse, same, type Labels, type MRow, type MTable, type Model, type Snap } from './state.ts';

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// diff as sorted keys: 'added t1', 'changed t1 renamed from t0', 'removed t1/r2', 'changed t1/r3 unmodified'.
// Names as at `to` (at `from` when removed, types.ts Change); a table one side lacks lists the other side's rows.
export function diffOf(a: Snap, b: Snap) {
  const keys: string[] = [];
  const key = (kind: string, name: string, renamed?: string, modified = true) =>
    keys.push(`${kind} ${name}${renamed ? ` renamed from ${renamed}` : ''}${modified ? '' : ' unmodified'}`);
  for (const uid of new Set([...a.keys(), ...b.keys()])) {
    const [x, y] = [a.get(uid), b.get(uid)];
    if (!x || !y) {
      const t = (x ?? y)!;
      key(x ? 'removed' : 'added', t.name);
      for (const r of t.rows.values()) key(x ? 'removed' : 'added', `${t.name}/${r.id}`);
      continue;
    }
    if (x.name !== y.name || canon(x.doc) !== canon(y.doc))
      key('changed', y.name, x.name !== y.name ? x.name : undefined, canon(x.doc) !== canon(y.doc));
    for (const r of new Set([...x.rows.keys(), ...y.rows.keys()])) {
      const [p, q] = [x.rows.get(r), y.rows.get(r)];
      if (!p || !q) key(p ? 'removed' : 'added', `${y.name}/${(p ?? q)!.id}`); // the table name at `to`, as it is on both
      else if (p.id !== q.id || !same(p.data, q.data))
        key('changed', `${y.name}/${q.id}`, p.id !== q.id ? p.id : undefined, !same(p.data, q.data));
    }
  }
  return keys.sort();
}

export function modelStep(m: Model, x: Act, L: Labels): unknown {
  const b = x.b ?? 'main';
  const a = x.a as any[];
  const at = (p: Point) => m.snapAt(p, L);
  const tableAt = (p: Point, name: string): MTable => m.table(at(p), name);
  const lk = links(m);
  const readRow = (s: Snap, t: MTable) => (r: MRow) => ({
    id: r.id,
    data: lk.project(s, t, r.data),
    version: readToken(m, s, t, r),
  });
  const backlinks = (p: Point, t: string, id: string) => lk.backlinks(at(p), tableAt(p, t).name, id);
  const branched: Record<string, (b: string, ...a: any[]) => unknown> = versioned(m, L, {
    ...rowWrites(m, L),
    ...schemaWrites(m),
    table: (b, name, doc) => m.createTable(b, name, doc),
    renameTable: (b, name, to) => m.renameTable(b, name, to),
    deleteTable: (b, name) => m.deleteTable(b, name),
    commit: (b, o = {}) => (o.select ? partial(m, b, o.select, true) : m.commit(b)),
    revert: (b, o = {}) => (o.select ? partial(m, b, o.select, false) : m.revert(b)),
  });
  const plain: Record<string, (...a: any[]) => unknown> = {
    project: (name, o = {}) => m.project(name, o.root),
    fork: (name, from) => m.fork(name, from, L),
    exportTo: (p, pkg) => m.exportTo(p, pkg, L),
    corrupt: (pkg, to, row) => m.corrupt(pkg, to, row),
    settle: () => ({}),
    see: (p, t, id) => {
      const r = [...tableAt(p, t).rows.values()].find((r) => r.id === id);
      return r ? readRow(at(p), tableAt(p, t))(r) : null;
    },
    rows: (p, t) => [...tableAt(p, t).rows.values()].map(readRow(at(p), tableAt(p, t))).sort(byId),
    backlinks,
    counts: (p, t, id, o = {}) => {
      const n = new Map<string, { table: string; path: string[]; rows: number }>();
      for (const { table, path } of backlinks(p, t, id)) {
        const key = `${table}\t${path.join('.')}`;
        n.set(key, { table, path, rows: Math.min((n.get(key)?.rows ?? 0) + 1, (o.upTo ?? Infinity) + 1) });
      }
      return [...n].sort().map(([, c]) => c);
    },
    linksFrom: (p, t, id) => lk.linksFrom(at(p), tableAt(p, t), id),
    tables: (p) =>
      [...at(p).values()]
        .filter((t) => !t.def)
        .map((t) => t.name)
        .sort(),
    defs: (p) => Object.fromEntries([...at(p).values()].filter((t) => t.def).map((t) => [t.name.slice(8), t.doc])),
    schema: (p, t) => tableAt(p, t).doc,
    diff: (p, q) => diffOf(at(p), at(q)),
    draftInfo: (b) => ({ changes: !m.sameSnap(m.branch(b).draft, m.branch(b).head.snap) }),
    revisions: (b) =>
      m.cur.revs
        .filter((r) => r.branch === (m.branch(b), b))
        .reverse()
        .map((r) => ({ rev: r, parent: r.parent })),
    branches: () =>
      [...m.cur.branches.values()]
        .map((br) => ({ name: br.name, head: br.head, forkedFrom: br.forkedFrom }))
        .sort((p, q) => (p.name < q.name ? -1 : 1)),
  };
  const run = () => {
    if (x.nowait && x.k in branched) return (branched[x.k](b, ...a), {}); // a job not waited for: its result unread
    if (x.k in branched) return branched[x.k](b, ...a);
    if (x.k in plain) return plain[x.k](...a);
    throw new Blind(x.k);
  };
  const request = x.call?.request;
  if (request === undefined) return run();
  // a request id: the first call runs; the same call again returns at once, changing nothing; another call is refused
  if (READS.has(x.k)) refuse('unsupported');
  // `wait` is not part of a call; a replayed write's result is not compared, a commit's revision is
  const [key, what] = [`${m.cur.name} ${JSON.stringify(request)}`, canon({ ...x, call: undefined, nowait: undefined })];
  const seen = m.requests.get(key);
  if (seen)
    return seen.what === what ? (m.tag('request replayed'), x.k === 'commit' ? seen.out : {}) : refuse('conflict');
  const out = run();
  m.requests.set(key, { what, out });
  return out;
}
