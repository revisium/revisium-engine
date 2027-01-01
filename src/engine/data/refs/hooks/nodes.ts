import { EngineError } from '../../../foundation/types/index.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import { valuePath } from '../../../versioning/field-sql/index.ts';
import { FIELDS, TABLES, uidOf } from '../addresses.ts';
import type { Edge } from '../edges.ts';

export async function checkReferenceNodes(ctx: Ctx, table: string, es: Edge[]) {
  const names = new Set([table, TABLES, FIELDS, ...(await ctx.tables()).map((t) => t.name)]);
  for (const f of es) {
    valuePath(f.path);
    refuseMissingTables(table, f, names);
    refuseUnfitPolicy(table, f);
    refuseOfWithoutTableReference(table, f, es);
    await refuseDanglingDefault(ctx, table, f);
  }
}

function refuseMissingTables(table: string, f: Edge, names: Set<string>) {
  for (const to of f.to) {
    if (!names.has(to)) {
      throw new EngineError('dangling_ref', `${table}.${f.field} links to a missing table: ${to}`, [{ table: to }]);
    }
  }
}

function refuseUnfitPolicy(table: string, f: Edge) {
  const policyFits: Record<string, boolean> = {
    restrict: true,
    clear: [f.schema.type].flat().includes('null'),
    'remove-item': f.keys.includes('*'),
  };
  if (!policyFits[f.on]) {
    throw new EngineError(
      'unsupported',
      `onRemove ${f.on} at ${table}.${f.field}: clear needs nullable, remove-item an array item`,
    );
  }
}

function refuseOfWithoutTableReference(table: string, f: Edge, es: Edge[]) {
  const namedByOf = (x: Edge) => x.target === TABLES && !x.of && x.keys.join() === f.of;
  const ofNamesNoTableReference = f.to.includes(FIELDS) && !es.some(namedByOf);
  if (ofNamesNoTableReference) {
    throw new EngineError('unsupported', `of names a top-level table reference of the same table: ${table}.${f.field}`);
  }
}

// A default is a write: it names a row ('' is none, as for any string).
async function refuseDanglingDefault(ctx: Ctx, table: string, f: Edge) {
  const d = f.schema.default;
  const linkingDefault = d != null && d !== '' && !f.of;
  if (!linkingDefault) {
    return;
  }
  const [to, id] = f.pair ? [d?.table, d?.row] : [f.target, d];
  const targetHeld = f.to.includes(to) && (await ctx.store.byId((await uidOf(ctx, to)) ?? '', [id])).length > 0;
  if (!targetHeld) {
    throw new EngineError('dangling_ref', `the default of ${table}.${f.field} links to a missing row: ${to}/${id}`, [
      { table: to, id },
    ]);
  }
}
