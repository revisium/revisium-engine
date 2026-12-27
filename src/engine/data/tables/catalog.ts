// Catalog rows (table CATALOG) are of two kinds, told apart here only: tables and definitions (`project:<name>`, and
// `builtin:<name>` a plugin provides), both data = { schema }. `set:` is a reserved prefix a table name may not take
// (change sets once lived in the catalog; they live on the branch row now, changesets.ts). A `host:` table is an ordinary
// table that the table list and a search over every table leave out unless asked (`{ host: true }`).
// Class Schemas: the schema trees of an engine, cached per version, with their validators. Then the catalog's changes and
// reads of a project: tables and definitions created, renamed, deleted; the names, a schema, the definitions at a point.
import type pg from 'pg';
import { Ajv, type ValidateFunction } from 'ajv';
import { EngineError, type At, type Expect, type HostOption, type SchemaInfo } from '../../foundation/types/types.ts';
import { DEFINITION, bundle, refsIn, resolve } from '../../foundation/schema-model/definitions.ts';
import {
  DIALECT,
  INDEXES,
  SLOT,
  identify,
  issuedIds,
  nodes,
  type Node,
  type Refs,
} from '../../foundation/schema-model/tree.ts';
import { storedView } from '../../foundation/schema-model/stored.ts';
import type { InDraft } from '../../runtime/draft-guard/index.ts';
import type { Ctx, Kind, Plugin } from '../../runtime/plugin-host/index.ts';
import { snapshot, type Point, type Put, type Q, type Scope, type Stored } from '../../foundation/db/index.ts';
import { drafted } from '../../versioning/calls/index.ts';
import { CATALOG, catalogRows, getRow, moveRow, putRows } from '../../versioning/versions/index.ts';
import type { WritePath } from '../rows/write.ts';

export const DEF = 'project:';
export const BUILTIN = 'builtin:';
export const SET = 'set:';
export const HOST = 'host:';
export const listedByDefault = (name: string, o: HostOption) => o.host === true || !name.startsWith(HOST);
// The catalog id of an op's `definition`: a project definition by its name (a built-in by its ref, as an upgrade writes it).
export const defId = (name: string) => (name.startsWith(BUILTIN) ? name : DEF + name);
export const kindOf = (id: string) => (id.startsWith(DEF) || id.startsWith(BUILTIN) ? 'def' : 'table');
// A catalog row's public name: a project definition's bare name (a table's and a built-in's as stored).
const publicName = (id: string) => (id.startsWith(DEF) ? id.slice(DEF.length) : id);
// The one refusal of a table name nothing at the point holds.
export const noTable = (name: string) => new EngineError('not_found', `no such table: ${name}`);
// A table method takes tables only (a definition's `project:<name>` is none).
export function tableOnly(name: string) {
  if (kindOf(name) !== 'table') throw noTable(name);
  return name;
}
// Every table a caller names is among the tables at the point.
export function requireTables(all: { name: string }[], names?: string[]) {
  for (const name of names ?? []) if (!all.some((t) => t.name === name)) throw noTable(name);
}

// An expected version is checked first: the catalog row `id` among `rows` (none: gone) must still
// show it.
export function expectVersion(rows: Stored[], id: string, expect?: string) {
  const stale = expect !== undefined && rows.find((r) => r.id === id)?.version !== expect;
  if (stale) throw new EngineError('conflict', `changed since read: ${id}`, [{ table: id }]);
}

export async function catalog(q: Q, p: Point, whole = false) {
  // whole: with the migration logs
  const content = await catalogRows(q, p, whole);
  const of = (k: string) => content.filter((r) => kindOf(r.id) === k);
  return { content, tables: of('table'), defs: of('def') } as Record<'content' | 'tables' | 'defs', Stored[]>;
}

// The one write of catalog rows (a table's or a definition's schema, a migration log); the hooks are its caller's: a
// created table or a merge passes schema events, a definition, a seed and a log step none. Returns the uids written.
export const writeCatalog = (q: Q, p: Point, rows: Put[]) => putRows(q, p, CATALOG, rows);

// The catalog row of table `name` at the point (a definition's name is no table).
async function tableRow(q: Q, p: Point, name: string) {
  const row = kindOf(name) === 'table' ? await getRow(q, p, CATALOG, name) : null;
  if (!row) throw noTable(name);
  return row;
}

// The definitions among catalog rows (later rows win); built-ins too.
const defsOf = (cat: { id: string; data: any }[]): Refs =>
  Object.assign({}, ...cat.filter((r) => kindOf(r.id) === 'def').map((r) => ({ [r.id]: r.data.schema })));

type Tree = { resolved: object; nodes: Node[]; check: ValidateFunction };

// The schemas of an engine: one Ajv with the keywords of the base and of its plugins, a validator per resolved schema
// and a tree per version (of each, the oldest of 1,000 goes), the built-ins at the code's versions and the kinds of its
// plugins.
export class Schemas {
  private readonly ajv = new Ajv({ addUsedSchema: false }); // a schema's `$id` is not a global name: two tables may share one
  readonly compiled = new Map<string, ValidateFunction>(); // read by a test: its size
  private readonly trees = new Map<string, Tree>();
  readonly shipped: Refs;
  readonly kinds: Refs; // each with `check`: its arguments' validator, defaults applied

  constructor(private readonly plugins: Plugin[]) {
    for (const k of [...plugins.map((p) => p.keyword), ...DIALECT, DEFINITION]) this.ajv.addKeyword(k);
    this.shipped = Object.assign({}, ...plugins.map((p) => p.builtins ?? {}));
    const args = new Ajv({ useDefaults: true, keywords: [SLOT] });
    const checked = (k: Kind) => ({
      ...k,
      check: args.compile({ type: 'object', additionalProperties: false, ...k.params }),
    });
    this.kinds = Object.fromEntries(
      plugins.flatMap((p) => Object.entries(p.kinds ?? {})).map(([r, k]) => [r, checked(k)]),
    );
  }

  // `$ref` targets: the engine's kinds, then the definitions among catalog rows.
  readonly refsOf = (cat: { id: string; data: any }[]): Refs => ({ ...this.kinds, ...defsOf(cat) });
  // The `$ref` targets at a point.
  readonly refsAt = async (q: Q, p: Point): Promise<Refs> => this.refsOf((await catalog(q, p)).defs);
  // A document that uses definitions (catalog rows: a kind is none) loads them.
  private readonly usesDefinitions = (schema: object) => refsIn(schema).some((r) => !(r in this.kinds));

  // A schema's tree: refs resolved (validation, plugins), its nodes, its validator; cached by `key` when it has one.
  // `owner`: the definition it is (its recursion is refused). A plugin keyword inside a union arm, a dictionary value or
  // the recursive part of a tree (also through a definition used there) is refused: no plugin handles those places.
  treeOf(raw: object, refs: Refs, key?: string, owner?: string): Tree {
    const cached = key && this.trees.get(key);
    if (cached) return cached;
    const ns = nodes(raw, refs, { path: [], ptr: '', via: 'root', required: true, owner });
    const resolved = resolve(raw, refs, owner);
    const text = JSON.stringify(resolved);
    const lineage = (n?: Node): Node[] => (n ? [n, ...lineage(n.parent)] : []);
    const loops = ns.filter((l) => l.loop !== undefined);
    // the recursive entry or a node below it; a shared definition used there is reached through it
    const repeats = (a: Node) => loops.some((l) => l.owner === a.owner && `${a.ptr}/`.startsWith(`${l.loop}/`));
    const unhandledPlace = (n: Node) =>
      lineage(n).some((a) => ['oneOf', 'additionalProperties'].includes(a.via) || repeats(a));
    const place = (n: Node) => `${n.owner ?? ''}${n.ptr}`;
    const kw = ns.flatMap((n) =>
      this.plugins
        .filter((p) => p.keyword in n.schema && unhandledPlace(n))
        .map((p) => [n.use?.$ref ?? p.keyword, place(n)]),
    );
    if (kw.length)
      throw new EngineError(
        'unsupported',
        `${kw[0][0]} inside a union arm, a dictionary value or a recursive tree: ${kw[0][1]}`,
      );
    const view = this.compiled.has(text) ? undefined : storedView(resolved); // rows are validated as stored
    try {
      if (view) this.compiled.set(text, this.ajv.compile(view));
    } catch (e) {
      throw new EngineError('invalid_data', `not a valid schema: ${(e as Error).message}`);
    }
    const t = { resolved, nodes: ns, check: this.compiled.get(text)! };
    if (this.compiled.size > 1000) {
      const [oldest, check] = this.compiled.entries().next().value!; // the oldest of 1,000 goes, from Ajv's cache too
      this.compiled.delete(oldest);
      this.ajv.removeSchema(check.schema);
    }
    if (key) {
      this.trees.set(key, t);
      if (this.trees.size > 1000) this.trees.delete(this.trees.keys().next().value!); // the oldest of 1,000 goes
    }
    return t;
  }

  // A table as plugins see it, plus its validator. The tree is cached by the catalog row version and, when the schema
  // uses definitions, the versions of all definitions at the point.
  private tableOf(r: Stored, defs: Stored[]) {
    const used = this.usesDefinitions(r.data.schema) ? defs : [];
    const version = [r.version, ...used.map((d) => d.version)].join();
    const t = this.treeOf(r.data.schema, this.refsOf(used), version);
    return {
      name: r.id,
      uid: r.uid,
      raw: r.data.schema as object,
      version,
      schema: t.resolved,
      nodes: t.nodes,
      check: t.check,
    };
  }

  readonly tables = async (q: Q, p: Point) => {
    const cat = await catalog(q, p);
    return cat.tables.map((r) => this.tableOf(r, cat.defs));
  };

  async table(q: Q, p: Point, name: string) {
    const row = await tableRow(q, p, name);
    return this.tableOf(row, this.usesDefinitions(row.data.schema) ? (await catalog(q, p)).defs : []);
  }
}
export type Compiled = Awaited<ReturnType<Schemas['table']>>;

type Changes = { db: pg.Pool; schemas: Schemas; path: WritePath; inDraft: InDraft; inDraftExclusively: InDraft };

// `project:`, `builtin:` and `set:` names are definitions and change sets (catalog rows too), not tables.
function plainNames(...names: (string | null)[]) {
  const reserved = (n: string | null) => n !== null && (kindOf(n) !== 'table' || n.startsWith(SET));
  if (names.some(reserved))
    throw new EngineError('unsupported', `a table name may not start with ${DEF}, ${BUILTIN} or ${SET}`);
}

// A row is an object: a table whose resolved root has another type (or a list of types) is refused.
export const objectRoot = (table: string, resolved: { type?: unknown }) => {
  if (resolved.type !== 'object') throw new EngineError('invalid_data', `a row schema has type object: ${table}`);
};

// A table in the Draft of `ctx` (createTable, a seed). Plugins `prepare` the schema as written; validation and the other
// hooks get it resolved (its indexes registered with an index job: the caller's `pending`).
export async function addTable(
  { schemas, path }: Pick<Changes, 'schemas' | 'path'>,
  ctx: Ctx,
  name: string,
  schema: object,
) {
  plainNames(name);
  const taken = await getRow(ctx.q, ctx.p, CATALOG, name);
  if (taken) throw new EngineError('exists', `table exists: ${name}`, [{ table: name }]);
  const refs = await schemas.refsAt(ctx.q, ctx.p);
  const raw = identify(schema, undefined, name, refs);
  const e = await path.prepare(ctx, { kind: 'schema' as const, table: name, schema: raw, nodes: nodes(raw) });
  const t = schemas.treeOf(e.schema, refs);
  objectRoot(name, t.resolved);
  await path.around(ctx, { ...e, schema: t.resolved, nodes: t.nodes }, () =>
    writeCatalog(ctx.q, ctx.p, [{ id: name, data: { schema: e.schema } }]),
  );
}

// A definition in the Draft of `ctx` (createDefinition, a seed).
export async function addDefinition({ schemas }: Pick<Changes, 'schemas'>, ctx: Ctx, name: string, schema: object) {
  const taken = await getRow(ctx.q, ctx.p, CATALOG, DEF + name);
  if (taken) throw new EngineError('exists', `definition exists: ${name}`, [{ table: DEF + name }]);
  if (nodes(schema).some((n) => INDEXES in n.schema))
    throw new EngineError('unsupported', 'x-indexes: only on the root of a table document');
  const refs = await schemas.refsAt(ctx.q, ctx.p);
  const doc = identify(schema, undefined, DEF + name, refs);
  schemas.treeOf(doc, refs, undefined, DEF + name);
  await writeCatalog(ctx.q, ctx.p, [{ id: DEF + name, data: { schema: doc } }]);
}

// Each Draft write of the catalog returns the Draft's version after it (and its index job, `pending`).
export const createTable = (
  engine: Pick<Changes, 'schemas' | 'path' | 'inDraft'>,
  s: Scope,
  branch: string,
  name: string,
  schema: object,
) =>
  engine.inDraft(s, branch, 'createTable', async (ctx) => {
    issuedIds(schema); // a seed's and a package's tables keep theirs
    await addTable(engine, ctx, name, schema);
    return drafted(ctx.q, ctx.p);
  });

// Not while a job runs (the guard table): replaying catalog changes into its generation is not supported.
export async function moveTable(
  { inDraft, inDraftExclusively, path }: Pick<Changes, 'inDraft' | 'inDraftExclusively' | 'path'>,
  s: Scope,
  branch: string,
  name: string,
  to: string | null,
  o: Expect = {},
) {
  tableOnly(name);
  plainNames(to);
  const op = to === null ? 'deleteTable' : 'renameTable';
  const checked = o.expect !== undefined;
  const change = async (ctx: Ctx) => {
    expectVersion((await catalog(ctx.q, ctx.p)).content, name, o.expect);
    await path.around(ctx, { kind: 'table', table: name, to }, () =>
      moveRow(ctx.q, ctx.p, { tbl: CATALOG, id: name }, to),
    );
    return drafted(ctx.q, ctx.p);
  };
  if (checked) {
    return inDraftExclusively(s, branch, op, change);
  }

  return inDraft(s, branch, op, change);
}

export const createDefinition = (
  engine: Pick<Changes, 'schemas' | 'inDraft'>,
  s: Scope,
  branch: string,
  name: string,
  schema: object,
) =>
  engine.inDraft(s, branch, 'createDefinition', async (ctx) => {
    await addDefinition(engine, ctx, name, schema);
    return drafted(ctx.q, ctx.p);
  });

export const deleteDefinition = (
  { inDraft, inDraftExclusively }: Pick<Changes, 'inDraft' | 'inDraftExclusively'>,
  s: Scope,
  branch: string,
  name: string,
  o: Expect = {},
) => {
  const change = async (ctx: Ctx) => {
    const id = DEF + name;
    const content = (await catalog(ctx.q, ctx.p)).content;
    expectVersion(content, id, o.expect);
    const users = content.filter((r) => refsIn(r.data.schema).includes(id)).map((r) => ({ table: r.id }));
    if (users.length)
      throw new EngineError('in_use', `definition ${name} is used by ${users.map((u) => u.table).join(', ')}`, users);
    await moveRow(ctx.q, ctx.p, { tbl: CATALOG, id }, null);
    return drafted(ctx.q, ctx.p);
  };
  if (o.expect !== undefined) {
    return inDraftExclusively(s, branch, 'deleteDefinition', change);
  }

  return inDraft(s, branch, 'deleteDefinition', change);
};

// Reads of documents as their saves take them (types.ts `SchemaInfo`), each with its catalog row's version.
const info = (r: Stored, schema = r.data.schema): SchemaInfo => ({
  name: publicName(r.id),
  schema,
  version: r.version,
});
export const tablesAt = (db: pg.Pool, s: Scope, at: At, o: HostOption = {}) =>
  snapshot(db, s, at, async (q, p) =>
    (await catalog(q, p)).tables.map((r) => r.id).filter((name) => listedByDefault(name, o)),
  );
// A kind as read: its version and parameters, for a form; it is never saved.
const kindInfo = ([name, k]: [string, any]): SchemaInfo => ({
  name,
  schema: { [DEFINITION]: { version: k.version, kind: true }, 'x-params': k.params },
  version: String(k.version),
});
type Reads = Pick<Changes, 'db' | 'schemas'>;
export const schemaAt = ({ db, schemas }: Reads, s: Scope, at: At, name: string, o: { bundle?: boolean } = {}) =>
  snapshot(db, s, at, async (q, p) => {
    const r = await tableRow(q, p, name);
    return o.bundle ? info(r, bundle(r.data.schema, await schemas.refsAt(q, p))) : info(r);
  });
export const definitionAt = ({ db, schemas }: Reads, s: Scope, at: At, name: string) =>
  snapshot(db, s, at, async (q, p) => {
    if (name in schemas.kinds) return kindInfo([name, schemas.kinds[name]]);
    const r = await getRow(q, p, CATALOG, defId(name));
    if (!r) throw new EngineError('not_found', `no such definition: ${name}`);
    return info(r);
  });
export const definitionsAt = ({ db, schemas }: Reads, s: Scope, at: At) =>
  snapshot(db, s, at, async (q, p) => [
    ...(await catalog(q, p)).defs.map((r) => info(r)),
    ...Object.entries(schemas.kinds).map(kindInfo),
  ]);
