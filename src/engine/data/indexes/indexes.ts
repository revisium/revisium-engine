// Declared indexes: the `x-indexes` keyword on the root of a table document. An entry names data paths in key
// order (`{ "fields": [["specs", "color"], ["specs", "weight"]] }`; "*" = the items of an array: a set); `{ "kind": "search" }`
// alone = the row's string and number values, for `search` (any other `kind` refused). A row's time is named as a query
// names it, by its name instead of a path (`{ "fields": [["category"], "createdAt"] }`): its column. Saved in its normal
// form; an entry kept from the document before a step follows the step's ops; a new one binds in the saved tree. Each
// entry becomes a spec of the one builder (store/indexes.ts).
// Then the indexes a table asks for, registered with its index job; `ensureIndex`; the indexes of a table and their state.
import { isDeepStrictEqual as same } from 'node:util';
import type pg from 'pg';
import { EngineError, type At, type ErrorCode, type IndexInfo, type Path } from '../../foundation/types/types.ts';
import { kindOf, noTable, type Schemas } from '../tables/catalog.ts';
import { followOps } from '../../foundation/kit/data.ts';
import type { Ctx, Event } from '../../runtime/plugin-host/plugin.ts';
import { INDEXES, format, nodes, segments, typesOf, type Node } from '../../foundation/schema-model/tree.ts';
import { columnOf } from '../../foundation/schema-model/stored.ts';
import { enqueue } from '../../runtime/jobs/control.ts';
import {
  SEARCH,
  assignIndexJob,
  built,
  register as registerSpecs,
  states,
  tablesNamed,
  type Key,
  type Spec,
} from './store/indexes.ts';
import { TIMES, keyAt, timeKey } from '../reads/store/query.ts';
import { snapshot, transaction } from '../../foundation/db/store/tx.ts';
import type { Q, Scope } from '../../foundation/db/store.ts';
import { CATALOG, getRow } from '../../versioning/versions/store/versions.ts';
import type { Edges } from '../refs/edges.ts';
import { specs } from '../refs/integrity.ts';

type Uses = { db: pg.Pool; schemas: Schemas; edges: Edges };
export type Entry = { fields: (Path | string)[]; kind?: 'search' };
const isTime = (p: unknown): p is string => typeof p === 'string' && TIMES.includes(p);
const FIELDS = 3; // at most per ordered entry: the whole key stays under the B-tree's entry limit

const refuse = (why: string, e?: unknown, code: ErrorCode = 'unsupported'): never => {
  throw new EngineError(code, `x-indexes: ${why}${e === undefined ? '' : ` ${JSON.stringify(e)}`}`);
};
// The one place an entry path is read: the list form ["a", "*", "b"] -> keys ('*' = an array item).
function keysOf(p: unknown, e?: Entry): Path {
  const isPath =
    Array.isArray(p) &&
    /^\w+(\.(\w+|\*))*$/.test(p.join('.')) &&
    p.every((k) => typeof k === 'string' && !k.includes('.'));
  return isPath ? (p as Path) : refuse('a path is a list of names (letters, digits, _) and "*"', e ?? p);
}
const normal = (es: Entry[]): Entry[] =>
  [...new Map(es.map((e) => [JSON.stringify(e), e])).entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, e]) => e);

// The specs the entries ask for, checked against the table's tree (refs followed): every path a node with a data place,
// a scalar of one type (nullable or a one-type union too) or a reference, reached through array items only; a path through
// an array alone in its entry.
export function specsOf(ns: Node[], entries: Entry[]): Spec[] {
  return entries.map((e) => {
    const searchEntry = e?.kind === 'search' && Object.keys(e).length === 1;
    if (searchEntry) return SEARCH; // the row's values (store/search.ts)
    const malformed =
      !e ||
      typeof e !== 'object' ||
      Object.keys(e).some((k) => k !== 'fields') ||
      !Array.isArray(e.fields) ||
      !e.fields.length;
    if (malformed) refuse('an entry has a list of `fields` only', e);
    const fields = e.fields.map((p) => (isTime(p) ? timeKey(p) : keyIn(ns, keysOf(p, e), e)));
    if (new Set(fields.map((f) => f.path)).size < fields.length) refuse('a field twice', e);
    const set = fields.some((f) => f.path.includes('[]'));
    const tooWide = (set && fields.length > 1) || fields.length > FIELDS;
    if (tooWide) refuse(`a path through an array is alone in its entry; at most ${FIELDS} fields`, e);
    return { kind: set ? 'set' : 'ordered', fields };
  });
}
// The key of a data path in the tree (a system field's: its column).
function keyIn(ns: Node[], keys: Path, e: Entry): Key {
  const n = ns.find((x) => x.path?.join() === keys.join()) ?? refuse('no such field', e, 'dangling_ref');
  const column = columnOf(n.schema);
  return { path: format(keys), type: typeOf(n, e), ...(column ? { column } : {}) };
}
function typeOf(n: Node, e: Entry): 'text' | 'number' {
  for (let x: Node | undefined = n; x; x = x.parent)
    if (x.via === 'additionalProperties') refuse('a dictionary value', e);
  const ts = new Set(typesOf(n.schema));
  const [t] = ts.size === 1 ? ts : [undefined];
  if (t === 'number' || t === 'integer') return 'number';
  if (t === 'string' || t === 'boolean') return 'text';
  return refuse('not a scalar of one type', e);
}

// The base's hook on schema events: prepare keeps the keyword on the root of a table document, follows kept entries
// through the ops and stores the normal form; after checks the entries against the saved tree.
export const indexHooks = {
  keyword: '',
  async prepare(ctx: Ctx, e: Event) {
    if (e.kind !== 'schema') return;
    const s = e.schema as any;
    const belowRoot = nodes(s).some((n) => INDEXES in n.schema && n.path?.length !== 0);
    const onDefinition = INDEXES in s && kindOf(e.table) === 'def';
    if (belowRoot || onDefinition) refuse('only on the root of a table document');
    if (!(INDEXES in s)) return;
    if (!Array.isArray(s[INDEXES])) refuse('a list of entries');
    const was: Entry[] = e.ops ? ((await getRow(ctx.q, ctx.p, CATALOG, e.table))?.data.schema[INDEXES] ?? []) : [];
    const follow = (x: Entry) => {
      const kept = was.some((w) => same(w, x)) && x.fields;
      if (!kept) return x;
      const removedInUse = (): never => {
        throw new EngineError(
          'in_use',
          `x-indexes entry ${JSON.stringify(x)} names a removed field: remove it in the same save`,
          [{ table: e.table }],
        );
      };
      const moved = (p: Path | string) => (isTime(p) ? p : (followOps(keysOf(p, x), e.ops!) ?? removedInUse()));
      return { ...x, fields: x.fields.map(moved) };
    };
    e.schema = { ...s, [INDEXES]: normal(s[INDEXES].map(follow)) };
  },
  async after(_: Ctx, e: Event) {
    const tableSchema = e.kind === 'schema' && kindOf(e.table) === 'table';
    if (tableSchema) specsOf(e.nodes, (e.schema as any)[INDEXES] ?? []);
  },
};

// The indexes a table schema asks for (store/indexes.ts): one per reference field and one per declared entry. Registered
// with the table's `index` job in the caller's transaction; the job builds them (jobs/steps.ts).
export const specsFor = (edges: Edges, schema: object) => [
  ...specs(edges, schema),
  ...specsOf(nodes(schema), (schema as any)[INDEXES] ?? []),
];
export async function register(q: Q, branch: number, uid: string, wanted: Spec[]) {
  const names = await registerSpecs(q, uid, wanted);
  if (names.length)
    await assignIndexJob(
      q,
      names,
      await enqueue(q, branch, { kind: 'index', key: `index:${uid}`, tables: [uid], args: { tbl: uid } }),
    );
}

// An index of the one builder (store/indexes.ts) on every table uid that ever had this name in the project, typed by its newest schema:
// registered with an index job of the branch that wrote that schema, built. No `analyze`: it deadlocks with a build.
export async function ensureIndex(
  { db, schemas }: Pick<Uses, 'db' | 'schemas'>,
  s: Scope,
  name: string,
  path: Path,
  kind: 'sort' | 'search' = 'sort',
) {
  const ts = await tablesNamed(db, s, name);
  if (!ts.length) throw noTable(name);
  const keyOf = async (t: (typeof ts)[number]) => {
    // typed in the schema resolved as the branch that wrote it saw it
    const key = keyAt(
      schemas.treeOf(t.schema, await schemas.refsAt(db, { branch: t.branch, rev: t.seq })).resolved,
      path,
    );
    if (!key) throw new EngineError('unsupported', `index path: ${format(path)}`);
    return key;
  };
  const specOf = async (t: (typeof ts)[number]): Promise<Spec> =>
    kind === 'search'
      ? { kind, fields: path.length ? [await keyOf(t)] : [] }
      : { kind: 'ordered', fields: [await keyOf(t)] };
  await transaction(db, async (c) => {
    for (const t of ts) await register(c, t.branch, t.uid, [await specOf(t)]);
  }); // one transaction: one request
  await built(
    db,
    ts.map((t) => t.uid),
  );
}

// An entry as `indexes` lists it (types.ts `IndexInfo`): a row's time as a path of its name ([f].flat()), as every
// other field.
const listed = (e: Entry) => (e.fields ? { fields: e.fields.map((f) => [f].flat()) } : { kind: 'search' as const });
// The table's `x-indexes` entries and the indexes of its reference fields not declared (`implicit`), with their state.
export const indexesOf = ({ db, schemas, edges }: Uses, s: Scope, at: At, name: string): Promise<IndexInfo[]> =>
  snapshot(db, s, at, async (q, p) => {
    const t = await schemas.table(q, p, name);
    const entries: Entry[] = (t.raw as any)[INDEXES] ?? [];
    const declared = specsOf(t.nodes, entries);
    const implicit = specsFor(edges, t.schema).filter((spec) => !declared.some((d) => same(d, spec)));
    const st = await states(q, t.uid, [...declared, ...implicit]);
    return [
      ...entries.map((e, i) => ({ ...listed(e), ...st[i] })),
      ...implicit.map((spec, i) => ({
        fields: [segments(spec.fields[0].path)],
        implicit: true as const,
        ...st[entries.length + i],
      })),
    ];
  });
