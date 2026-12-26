// References, once for every plugin. A value edge is a field whose keyword (a plugin with `edge: 'value'`: x-link) names
// a table; a client writes and reads the id of a row of it, the store holds that row's permanent identity (its uid), so a
// rename of the row writes nothing else. A read edge is a field computed from rows reached through value edges (a plugin's
// `reads`: cross-row formulas; features/derive/dependants.ts). A table reference (`edge: 'table'`) is a value edge into
// the catalog; a field reference (`edge: 'field'`) holds the field's address in the table its row's top-level `of` field
// names (fieldsOf), so a rename or move of the field writes nothing either. Here: the edges of a schema tree (compiled
// once per tree) and the one walker over every occurrence of a value edge in a row. Beside it: encode.ts (names ↔ uids),
// integrity.ts (hooks, referrers, partial), convert.ts (a migration's per-field conversion), query.ts (queries on links).
import { EngineError, type ErrorCode, type Path, type Select } from '../../foundation/types/types.ts';
import { get, map, underPattern } from '../../foundation/kit/data.ts';
import type { Ctx, Plugin } from '../../runtime/plugin-host/plugin.ts';
import { catalog } from '../tables/catalog.ts';
import { fields, format, type Node } from '../../foundation/schema-model/tree.ts';
import { CATALOG } from '../../versioning/versions/store/versions.ts';

// The targets of table and field references.
export const TABLES = '#tables';
export const FIELDS = '#fields';

// keys: where the value sits (a pair: its object); path: the indexed row value ('owner.row' for a pair); to: target tables.
export type Edge = {
  table: string;
  uid: string;
  field: string;
  path: string;
  keys: string[];
  target: string;
  to: string[];
  pair: boolean;
  on: string;
  schema: any;
  of?: string;
};
export type Target = { table: string; ids: string[]; to?: string[] }; // table: a name, or for a pair the stored table uid (in `to`)

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const noHop = (e: Edge) => e.pair || e.target.startsWith('#'); // a pair, a table or field reference
const named = (add: Select[]) =>
  add.map((a) => a.table + (a.id ? `/${a.id}` : '') + (a.path ? `.${a.path.join('.')}` : '')).join(', ');
// A refusal naming tables, rows or fields: all of them in the message, the first ones as its subjects (EngineError).
export const namedRefusal = (code: ErrorCode, reason: string, subjects: Select[]) =>
  new EngineError(code, `${reason}: ${named(subjects)}`, subjects);

// `data` as the removal of the rows `holds` names leaves it at edge `f` (clear or remove-item): a reference to one cleared
// (null), or the array item holding it dropped. Pure: the write path's repair and the diff's `removal` test.
export const repair = (holds: (v: any) => boolean) => (data: unknown, f: { on: string; keys: Path }) =>
  f.on === 'clear'
    ? map(data, f.keys, (v) => (holds(v) ? null : v))
    : map(data, f.keys.slice(0, f.keys.lastIndexOf('*')), (a) =>
        Array.isArray(a) ? a.filter((x) => !holds(get(x, f.keys.slice(f.keys.lastIndexOf('*') + 1)))) : a,
      );

// The edges the plugins declare: their keywords and edge classes, the kinds that write each class (a keyword value:
// `{ to, onRemove, pair? }` of a link (`to`: one table, or a pair's tables), `{ onRemove }`, `{ of, onRemove }`; `onRemove`:
// what a referrer gets when its target row goes: restrict (refused), clear (null), remove-item (its array item)), and the
// edges of each schema tree, compiled once per tree.
export class Edges {
  readonly classes: Map<string, string>;
  readonly keywords: string[];
  readonly kinds: Map<string, string[]>; // edge class → the refs of the kinds that write it
  private readonly compiled = new WeakMap<Node[], Edge[]>();

  constructor(plugins: Plugin[]) {
    const edged = plugins.filter((p) => p.edge);
    this.classes = new Map(edged.map((p) => [p.keyword, p.edge!]));
    this.keywords = [...this.classes.keys()];
    this.kinds = new Map(edged.map((p) => [p.edge!, Object.keys(p.kinds ?? {})]));
  }

  private classed(k: string, v: any): { to: string[]; onRemove: string; pair?: boolean; of?: string } {
    const edgeClass = this.classes.get(k);
    return { ...v, to: edgeClass === 'value' ? [v.to].flat() : [edgeClass === 'table' ? TABLES : FIELDS] };
  }

  // Value edges of a schema tree (compiled once per tree); of the tables at the point that point at table `target`.
  edgesOf(ns: Node[], table = '', uid = ''): Edge[] {
    if (!this.compiled.has(ns)) this.compiled.set(ns, this.compile(ns, table, uid));
    const es = this.compiled.get(ns)!;
    return table ? es.map((e) => ({ ...e, table, uid })) : es;
  }

  private compile(ns: Node[], table: string, uid: string): Edge[] {
    return this.keywords.flatMap((k) =>
      fields(ns, k).map((f) => {
        const { to, onRemove, of, pair = false } = this.classed(k, f.value);
        return {
          table,
          uid,
          field: f.path,
          path: pair ? `${f.path}.row` : f.path,
          keys: f.keys,
          target: to[0],
          to,
          pair,
          on: onRemove,
          schema: f.schema,
          of,
        };
      }),
    );
  }
  readonly atPoint = async (ctx: Ctx) => (await ctx.tables()).flatMap((t) => this.edgesOf(t.nodes, t.name, t.uid));
  readonly visible = async (ctx: Ctx) =>
    (await this.atPoint(ctx)).map((e) => ({
      table: e.table,
      path: e.field,
      target: noHop(e) ? null : e.target,
    }));
  readonly into = async (ctx: Ctx, target: string) => {
    const pointsInto = (e: Edge) => e.to.includes(target) || (target === TABLES && e.of);
    return (await this.atPoint(ctx)).filter(pointsInto).sort((a, b) => cmp(a.table, b.table) || cmp(a.path, b.path));
  };

  // The walker: `data` with fn(row value, edge, its table, concrete path) at every occurrence of a value edge (absent or
  // null = no reference; '*' = every element); a pair {table, row} is one occurrence, its table mapped by `tb`; a field's
  // table is its row's `of` value.
  readonly each = (
    ns: Node[],
    data: unknown,
    fn: (v: string, e: Edge, table: string, at: Path) => unknown,
    tb = (t: string) => t,
  ) =>
    this.edgesOf(ns).reduce(
      (d, e) =>
        map(d, e.keys, (v: any, at) => {
          if (e.pair) {
            const isPair = typeof v?.table === 'string' && typeof v.row === 'string';
            return isPair ? { ...v, row: fn(v.row, e, v.table, at), table: tb(v.table) } : v;
          }
          if (typeof v !== 'string') return v;
          return fn(v, e, e.of ? String(get(data, [e.of])) : e.target, at);
        }),
      data,
    );
  targets(ns: Node[], rows: { data: unknown }[]): Target[] {
    const out = new Map<string, Target>();
    const collect = (v: string, e: Edge, table: string) => {
      if (e.of) return v; // a field reference has no target rows
      const key = e.path + table;
      if (!out.has(key)) out.set(key, { table, ids: [], ...(e.pair ? { to: e.to } : {}) });
      out.get(key)!.ids.push(v);
      return v;
    };
    for (const r of rows) this.each(ns, r.data, collect);
    return [...out.values()];
  }
  // The polymorphic pair a path falls in or below (its keys): one unit for selections, merges and bulk changes.
  readonly pairOf = (ns: Node[], p: Path) => this.edgesOf(ns).find((e) => e.pair && underPattern(p, e.keys))?.keys;
}

export const uidOf = async (ctx: Ctx, name: string) =>
  name === TABLES ? CATALOG : (await ctx.tables()).find((t) => t.name === name)?.uid;

// Fields of tables (any tree of theirs) with their address: the table's uid, per `$ref` passed its use site's x-id and
// the definition's uid, then the field's x-id. A rename or move keeps it; a field removed, or reached through another
// definition, loses it. `key`: as the field path is looked up in encode.
export const fieldsOf = async (ctx: Ctx, ts: { name: string; uid: string; nodes: Node[] }[]) => {
  const defs = new Map((await catalog(ctx.q, ctx.p)).defs.map((d) => [d.id, d.uid]));
  return ts.flatMap((t) =>
    t.nodes
      .filter((n) => n.path?.length)
      .map((n) => ({
        key: `#${t.name}\0${format(n.path!)}`,
        path: format(n.path!),
        addr: [t.uid, ...(n.site ?? []).map((x) => defs.get(x) ?? x), n.schema['x-id']].join('/'),
      })),
  );
};
