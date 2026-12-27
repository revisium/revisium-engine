import { EngineError, type Expect } from '../../foundation/types/types.ts';
import { refsIn } from '../../foundation/schema-model/definitions.ts';
import { INDEXES, identify, nodes } from '../../foundation/schema-model/tree.ts';
import type { Scope, Stored } from '../../foundation/db/index.ts';
import type { Ctx } from '../../runtime/plugin-host/index.ts';
import { drafted } from '../../versioning/calls/index.ts';
import { CATALOG, getRow, moveRow } from '../../versioning/versions/index.ts';
import { catalog, expectVersion, writeCatalog } from './catalog.ts';
import { DEF } from './names.ts';
import { draftTransaction } from './transaction.ts';
import type { Document, InBranch, Uses } from './types.ts';

export async function addDefinition({ schemas }: Pick<Uses, 'schemas'>, ctx: Ctx, name: string, schema: object) {
  const taken = await getRow(ctx.q, ctx.p, CATALOG, DEF + name);
  if (taken) {
    throw new EngineError('exists', `definition exists: ${name}`, [{ table: DEF + name }]);
  }
  if (nodes(schema).some((n) => INDEXES in n.schema)) {
    throw new EngineError('unsupported', 'x-indexes: only on the root of a table document');
  }
  const refs = await schemas.refsAt(ctx.q, ctx.p);
  const doc = identify(schema, undefined, DEF + name, refs);
  schemas.treeOf(doc, refs, undefined, DEF + name);
  await writeCatalog(ctx.q, ctx.p, [{ id: DEF + name, data: { schema: doc } }]);
}

export const createDefinition = (engine: Pick<Uses, 'schemas' | 'inDraft'>, s: Scope, definition: Document) =>
  engine.inDraft(s, definition.branch, 'createDefinition', async (ctx) => {
    await addDefinition(engine, ctx, definition.name, definition.schema);
    return drafted(ctx.q, ctx.p);
  });

export const deleteDefinition = (
  engine: Pick<Uses, 'inDraft' | 'inDraftExclusively'>,
  s: Scope,
  of: InBranch,
  o: Expect = {},
) => {
  const expect = o.expect;
  return draftTransaction(engine, expect)(s, of.branch, 'deleteDefinition', (ctx) =>
    removeDefinition(ctx, of.name, expect),
  );
};

async function removeDefinition(ctx: Ctx, name: string, expect?: string) {
  const id = DEF + name;
  const content = (await catalog(ctx.q, ctx.p)).content;
  expectVersion(content, id, expect);
  refuseUsedDefinition(content, id, name);
  await moveRow(ctx.q, ctx.p, { tbl: CATALOG, id }, null);
  return drafted(ctx.q, ctx.p);
}

function refuseUsedDefinition(content: Stored[], id: string, name: string) {
  const users = content.filter((r) => refsIn(r.data.schema).includes(id)).map((r) => ({ table: r.id }));
  if (users.length) {
    throw new EngineError('in_use', `definition ${name} is used by ${users.map((u) => u.table).join(', ')}`, users);
  }
}
