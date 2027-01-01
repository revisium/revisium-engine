import { EngineError, type Expect } from '../../foundation/types/index.ts';
import { identify, issuedIds, nodes } from '../../foundation/schema-model/index.ts';
import type { Scope } from '../../foundation/db/index.ts';
import type { Ctx } from '../../runtime/plugin-host/index.ts';
import { drafted } from '../../versioning/call-context/index.ts';
import { CATALOG, getRow, moveRow } from '../../versioning/versions/index.ts';
import { catalog, expectVersion, writeCatalog } from './catalog.ts';
import { refuseReservedName, tableOnly } from './names.ts';
import { draftTransaction } from './transaction.ts';
import type { CatalogPath, Document, InBranch, Uses } from './types.ts';

type Move = InBranch & { to: string | null };

// Plugins `prepare` the schema as written; validation and the other hooks get it resolved.
export async function addTable(
  { schemas, path }: Pick<Uses, 'schemas' | 'path'>,
  ctx: Ctx,
  name: string,
  schema: object,
) {
  refuseReservedName(name);
  const taken = await getRow(ctx.q, ctx.p, CATALOG, name);
  if (taken) {
    throw new EngineError('exists', `table exists: ${name}`, [{ table: name }]);
  }
  const refs = await schemas.refsAt(ctx.q, ctx.p);
  const raw = identify(schema, undefined, name, refs);
  const e = await path.prepare(ctx, { kind: 'schema' as const, table: name, schema: raw, nodes: nodes(raw) });
  const t = schemas.treeOf(e.schema, refs);
  requireObjectRoot(name, t.resolved);
  await path.around(ctx, { ...e, schema: t.resolved, nodes: t.nodes }, () =>
    writeCatalog(ctx.q, ctx.p, [{ id: name, data: { schema: e.schema } }]),
  );
}

export function requireObjectRoot(table: string, resolved: { type?: unknown }) {
  if (resolved.type !== 'object') {
    throw new EngineError('invalid_data', `a row schema has type object: ${table}`);
  }
}

export const createTable = (engine: Pick<Uses, 'schemas' | 'path' | 'inDraft'>, s: Scope, table: Document) =>
  engine.inDraft(s, table.branch, 'createTable', async (ctx) => {
    // A seed's and a package's tables keep the ids they were issued.
    issuedIds(table.schema);
    await addTable(engine, ctx, table.name, table.schema);
    return drafted(ctx.q, ctx.p);
  });

// Not while a job runs (the guard table): replaying catalog changes into its generation is not supported.
export async function moveTable(
  engine: Pick<Uses, 'inDraft' | 'inDraftExclusively' | 'path'>,
  s: Scope,
  move: Move,
  o: Expect = {},
) {
  tableOnly(move.name);
  refuseReservedName(move.to);
  const expect = o.expect;
  const op = move.to === null ? 'deleteTable' : 'renameTable';
  const change = (ctx: Ctx) => moveInDraft(engine.path, ctx, move, expect);
  return draftTransaction(engine, expect)(s, move.branch, op, change);
}

async function moveInDraft(path: CatalogPath, ctx: Ctx, move: Move, expect?: string) {
  expectVersion((await catalog(ctx.q, ctx.p)).content, move.name, expect);
  await path.around(ctx, { kind: 'table', table: move.name, to: move.to }, () =>
    moveRow(ctx.q, ctx.p, { tbl: CATALOG, id: move.name }, move.to),
  );

  return drafted(ctx.q, ctx.p);
}
