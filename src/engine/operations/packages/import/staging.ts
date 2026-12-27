// The package's catalog staged at G: renames first (a new entry may take the old name), then each new entry written;
// a changed document of a matched entry goes to the migration.
import { isDeepStrictEqual as same } from 'node:util';
import { nodes } from '../../../foundation/schema-model/tree.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import { CATALOG, moveRow } from '../../../versioning/versions/index.ts';
import { kindOf, writeCatalog } from '../../../data/tables/catalog.ts';
import type { Migrating } from '../../migrations/index.ts';
import { aligned } from './catalog.ts';
import type { Line, Matched } from './types.ts';

export type Staged = { name: string; uid: string; schema: object };

export async function stageCatalog(engine: Migrating, ctx: Ctx, matched: Matched[]) {
  for (const x of matched) {
    const renamed = x.to && x.to.id !== x.l.name;
    if (renamed) {
      await moveEntry(engine, ctx, x.to!.id, x.l.name);
    }
  }

  const staged: Staged[] = [];
  const docs: Record<string, object> = {};
  for (const { l, to, by, uid } of matched) {
    const doc = by === 'name' ? aligned(l.schema, to!.data.schema) : l.schema;
    const changed = to && !same(doc, to.data.schema);
    if (changed) {
      docs[l.name] = doc;
    }

    if (to) {
      continue;
    }

    const schema = await stagedSchema(engine, ctx, l);
    await writeCatalog(ctx.q, ctx.p, [{ id: l.name, uid, data: { schema } }]);
    staged.push({ name: l.name, uid, schema });
  }

  return { docs, staged };
}

// A catalog entry renamed or (`to` null) removed: a table's through the write path.
export async function moveEntry(engine: Pick<Migrating, 'path'>, ctx: Ctx, id: string, to: string | null) {
  const moved = () => moveRow(ctx.q, ctx.p, { tbl: CATALOG, id }, to);
  if (kindOf(to ?? id) === 'table') {
    await engine.path.around(ctx, { kind: 'table', table: id, to }, moved);
  } else {
    await moved();
  }
}

async function stagedSchema(engine: Migrating, ctx: Ctx, l: Line) {
  if (l.kind !== 'table') {
    return l.schema;
  }

  const prepared = await engine.path.prepare(ctx, {
    kind: 'schema',
    table: l.name,
    schema: l.schema,
    nodes: nodes(l.schema),
  });
  return prepared.schema;
}
