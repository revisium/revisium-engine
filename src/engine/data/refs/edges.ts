import type { Path } from '../../foundation/types/index.ts';
import { get, map, underPattern } from '../../foundation/row-data/index.ts';
import { fields, type Node } from '../../foundation/schema-model/index.ts';
import type { Ctx, Plugin } from '../../runtime/plugin-host/index.ts';
import { FIELDS, TABLES } from './addresses.ts';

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

// table: a name, or for a pair the stored table uid (in `to`).
export type Target = { table: string; ids: string[]; to?: string[] };

type Visit = (v: string, e: Edge, table: string, at: Path) => unknown;

// The edges the plugins declare (a keyword with an `edge` class, and the kinds that write each class), and the edges
// of each schema tree, compiled once per tree.
export class Edges {
  readonly classes: Map<string, string>;
  readonly keywords: string[];
  readonly kinds: Map<string, string[]>;
  private readonly compiled = new WeakMap<Node[], Edge[]>();

  constructor(plugins: Plugin[]) {
    const edged = plugins.filter((p) => p.edge);
    this.classes = new Map(edged.map((p) => [p.keyword, p.edge!]));
    this.keywords = [...this.classes.keys()];
    this.kinds = new Map(edged.map((p) => [p.edge!, Object.keys(p.kinds ?? {})]));
  }

  // With `table`: the edges as those of that table at the point.
  edgesOf(ns: Node[], table = '', uid = ''): Edge[] {
    if (!this.compiled.has(ns)) {
      this.compiled.set(ns, this.compile(ns, table, uid));
    }
    const es = this.compiled.get(ns)!;
    if (!table) {
      return es;
    }

    return es.map((e) => ({ ...e, table, uid }));
  }

  private compile(ns: Node[], table: string, uid: string): Edge[] {
    return this.keywords.flatMap((k) =>
      fields(ns, k).map((f) => {
        const { to, onRemove, of, pair = false } = this.classed(k, f.value);
        const path = pair ? `${f.path}.row` : f.path;
        return {
          table,
          uid,
          field: f.path,
          path,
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

  private classed(k: string, v: any): { to: string[]; onRemove: string; pair?: boolean; of?: string } {
    const edgeClass = this.classes.get(k);
    if (edgeClass === 'value') {
      return { ...v, to: [v.to].flat() };
    }

    return { ...v, to: [edgeClass === 'table' ? TABLES : FIELDS] };
  }

  readonly atPoint = async (ctx: Ctx) => (await ctx.tables()).flatMap((t) => this.edgesOf(t.nodes, t.name, t.uid));

  readonly visible = async (ctx: Ctx) =>
    (await this.atPoint(ctx)).map((e) => ({ table: e.table, path: e.field, target: noHop(e) ? null : e.target }));

  readonly into = async (ctx: Ctx, target: string) => {
    const pointsInto = (e: Edge) => e.to.includes(target) || (target === TABLES && e.of);
    return (await this.atPoint(ctx)).filter(pointsInto).sort((a, b) => cmp(a.table, b.table) || cmp(a.path, b.path));
  };

  // `fn` at every occurrence of a value edge in `data` (absent or null: no reference; '*': every element). A pair
  // {table, row} is one occurrence, its table mapped by `tb`; a field reference's table is its row's `of` value.
  readonly each = (ns: Node[], data: unknown, fn: Visit, tb = (t: string) => t) =>
    this.edgesOf(ns).reduce(
      (d, e) =>
        map(d, e.keys, (v: any, at) => {
          if (e.pair) {
            const isPair = typeof v?.table === 'string' && typeof v.row === 'string';
            return isPair ? { ...v, row: fn(v.row, e, v.table, at), table: tb(v.table) } : v;
          }
          if (typeof v !== 'string') {
            return v;
          }

          return fn(v, e, e.of ? String(get(data, [e.of])) : e.target, at);
        }),
      data,
    );

  targets(ns: Node[], rows: { data: unknown }[]): Target[] {
    const out = new Map<string, Target>();
    const collect = (v: string, e: Edge, table: string) => {
      if (e.of) {
        return v;
      }
      const key = e.path + table;
      if (!out.has(key)) {
        out.set(key, newTarget(table, e));
      }
      out.get(key)!.ids.push(v);
      return v;
    };
    for (const r of rows) {
      this.each(ns, r.data, collect);
    }

    return [...out.values()];
  }

  // The polymorphic pair a path falls in or below (its keys): one unit for selections, merges and bulk changes.
  readonly pairOf = (ns: Node[], p: Path) => this.edgesOf(ns).find((e) => e.pair && underPattern(p, e.keys))?.keys;
}

const newTarget = (table: string, e: Edge): Target => (e.pair ? { table, ids: [], to: e.to } : { table, ids: [] });

function cmp(a: string, b: string) {
  if (a < b) {
    return -1;
  }

  return a > b ? 1 : 0;
}

// A pair, a table or a field reference.
const noHop = (e: Edge) => e.pair || e.target.startsWith('#');
