// `find`: every value of one definition (a built-in or a project one) in every table at a point, by table name, row id,
// then path, paged across tables. The places come from each table's schema (definitions.ts `refPaths`: also through other
// definitions, into arrays and recursions); every array item is a value of its own. Values read as `get` reads them; `where`
// is the query language with the value as `data`. Admission as `search` without its index: the tables that use the
// definition are read whole while they hold at most `scanLimit` versions together, else `scan_refused` naming them.
import { EngineError, type At, type FindOptions, type Found, type Path } from '../../foundation/types/types.ts';
import type { Point, Q, Scope, Stored } from '../../foundation/db/store.ts';
import { snapshot } from '../../foundation/db/store/tx.ts';
import { refPaths, type At as Place } from '../../foundation/schema-model/definitions.ts';
import { FIRST_N, plain, seq } from '../../foundation/kit/data.ts';
import { LIMIT, pageOf } from '../../foundation/kit/page.ts';
import { matching, versionsUpTo } from './store/query.ts';
import { getRow, listRows } from '../../versioning/versions/store/versions.ts';
import { BUILTIN, DEF, requireTables, type Compiled } from '../tables/catalog.ts';
import { shown, times, type Uses } from './rows.ts';

type Using = { table: Compiled; places: Place[] };
type Cursor = [table: string, id: string, path: Path];

export const findAt = (engine: Uses, s: Scope, at: At, ref: string, o: FindOptions = {}) =>
  snapshot(engine.db, s, at, async (q, p) => {
    const using = await tablesUsing(engine, q, p, ref, o.tables);
    await admit(q, using, engine.scanLimit);
    const limit = o.limit ?? LIMIT;
    const after: Cursor | undefined = o.after ? JSON.parse(o.after) : undefined;
    const found: Found[] = [];
    for (const u of using.filter((x) => !after || x.table.name >= after[0])) {
      const resumed = after?.[0] === u.table.name ? after : undefined;
      if (resumed) {
        const row = await getRow(q, p, u.table.uid, resumed[1]);
        const rest = await valuesOf(engine, q, p, u, row ? [row] : [], o.where);
        found.push(...rest.filter((f) => comparePaths(f.path, resumed[2]) > 0));
      }
      for (let last = resumed?.[1] ?? null, rows: Stored[] = []; found.length <= limit; last = rows.at(-1)!.id) {
        rows = await listRows(q, p, u.table.uid, last, limit + 1);
        if (!rows.length) break;
        found.push(...(await valuesOf(engine, q, p, u, rows, o.where)));
      }
    }
    return pageOf(found, limit, (f) => JSON.stringify([f.table, f.id, f.path]));
  });

// The tables at the point (or `tables`) that use the definition, by name. A definition is named as in `setDefinition`
// (a project one by its bare name) or as its `$ref`.
async function tablesUsing(engine: Uses, q: Q, p: Point, ref: string, only?: string[]): Promise<Using[]> {
  const refs = await engine.schemas.refsAt(q, p);
  const name = ref.startsWith(DEF) || ref.startsWith(BUILTIN) ? ref : DEF + ref;
  if (!(name in refs)) throw new EngineError('not_found', `no such definition: ${ref}`);
  const all = await engine.schemas.tables(q, p);
  requireTables(all, only);
  return all
    .filter((t) => !only || only.includes(t.name))
    .map((t) => ({ table: t, places: refPaths(t.raw, refs, name) }))
    .filter((u) => u.places.length)
    .sort((a, b) => (a.table.name < b.table.name ? -1 : 1));
}

// The tables are read whole: refused while they hold more than `limit` versions together.
async function admit(q: Q, using: Using[], limit: number) {
  const sizes = await seq(using, (u) => versionsUpTo(q, u.table.uid, limit + 1));
  if (sizes.reduce((a, b) => a + b, 0) <= limit) return;
  const named = using.filter((_, i) => sizes[i]).map((u) => u.table.name);
  throw new EngineError(
    'scan_refused',
    `more than ${limit} versions in the tables that use the definition: ${named.join(', ')}; name fewer tables`,
    named.slice(0, FIRST_N).map((table) => ({ table })),
  );
}

// The definition's values in these rows (as `get` reads them), each row's by path, those `where` takes.
async function valuesOf(engine: Uses, q: Q, p: Point, u: Using, rows: Stored[], where?: FindOptions['where']) {
  const read = await shown(engine, q, p, u.table.nodes, rows);
  const found = read.flatMap((r) => {
    const row = { table: u.table.name, id: r.id, version: r.version!, ...times(r) };
    return u.places
      .flatMap((place) => valuesAt(r.data, place))
      .sort((a, b) => comparePaths(a[0], b[0]))
      .map(([path, value]): Found => ({ ...row, path, value }));
  });
  if (!where || !found.length) return found;
  const values = found.map((f) => f.value);
  const taken = await matching(q, values, where);
  return found.filter((_, i) => taken[i]);
}

// The values at a place of a row, with their paths: '*' takes every array item or dictionary value; a place under a
// recursion (`under`: the length of the recursive use's path, `every`: its steps) is found again a step deeper, at any depth.
function valuesAt(data: unknown, { path, under = path.length, every = [] }: Place): [Path, unknown][] {
  const follow = (start: [Path, unknown][], segments: Path) =>
    segments.reduce((xs, k) => xs.flatMap(([at, x]) => step(at, x, k)), start);
  const levels = (xs: [Path, unknown][]): [Path, unknown][] =>
    xs.length ? [...xs, ...levels(every.flatMap((s) => follow(xs, s)))] : [];
  return follow(levels(follow([[[], data]], path.slice(0, under))), path.slice(under));
}
const step = (at: Path, x: unknown, k: string): [Path, unknown][] => {
  if (k !== '*') return plain(x) && k in x ? [[[...at, k], x[k]]] : [];
  const members = Array.isArray(x) ? x.map((v, i) => [String(i), v] as const) : plain(x) ? Object.entries(x) : [];
  return members.map(([key, v]) => [[...at, key], v]);
};

// Path order: segment by segment, array indexes as numbers, a path before the paths below it.
function comparePaths(a: Path, b: Path): number {
  const i = a.findIndex((k, j) => k !== b[j]);
  if (i < 0 || i >= b.length) return a.length - b.length;
  const indexes = /^\d+$/.test(a[i]) && /^\d+$/.test(b[i]);
  return indexes ? Number(a[i]) - Number(b[i]) : a[i] < b[i] ? -1 : 1;
}
