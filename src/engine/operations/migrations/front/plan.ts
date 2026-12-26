import { isDeepStrictEqual as same } from 'node:util';
import { EngineError, type LogOp, type Op, type Path } from '../../../foundation/types/types.ts';
import { pathChecked } from '../../../foundation/kit/data.ts';
import { placed, refPaths, resolve } from '../../../foundation/schema-model/definitions.ts';
import { identify, nodes, type Refs } from '../../../foundation/schema-model/tree.ts';
import type { Stored } from '../../../foundation/db/index.ts';
import { defId, kindOf, objectRoot } from '../../../data/tables/catalog.ts';
import { addedValue } from './added-value.ts';
import { editSchema } from './edit.ts';

// `src[k]`: the input op row op k came from (-1 a reference conversion, `ops.length` a marker).
export type Target = { name: string; uid: string; schema: object; ops: LogOp[]; rows: LogOp[]; src: number[] };

export type Front = (cat: Stored[]) => { ops: Op[]; targets: Target[] };

export type RefsOf = (cat: Stored[]) => Refs;

type Planning = { ops: Op[]; refs: Refs; shared: Op[]; saved: string[] };

type Use = [onRows: Op, from: Op];

export function plan(cat: Stored[], input: Op[], refsOf: RefsOf, docs: Record<string, object> = {}): Target[] {
  const ops = input.map((o) => ({ ...o }));
  checkPaths(ops);
  const edited = editedCatalog(cat, ops, refsOf, docs);
  refuseUnknownTargets(cat, ops);
  const refs = refsOf(edited);
  resolveAddedValues(ops, refs, edited);
  const planning = { ops, refs, shared: ops.filter((o) => o.definition !== undefined), saved: savedNames(cat, docs) };
  return edited.flatMap((r) => targetsOf(r, planning));
}

const targetName = (o: Op) => (o.definition !== undefined ? defId(o.definition) : o.table);

const opsOn = (ops: Op[], name: string) => ops.filter((o) => targetName(o) === name);

const elementOf = (p: Path) => String(p.slice(0, p.lastIndexOf('*') + 1));

function checkPaths(ops: Op[]): void {
  for (const o of ops) {
    pathChecked(o.path);
    if (o.op === 'move') {
      pathChecked(o.to);
    }
  }

  for (const o of ops) {
    if (o.op === 'move' && elementOf(o.path) !== elementOf(o.to)) {
      throw new EngineError('unsupported', `a move out of or into an array element: ${o.path.join('.')}`);
    }
  }
}

function editedCatalog(cat: Stored[], ops: Op[], refsOf: RefsOf, docs: Record<string, object>): Stored[] {
  const kinds = refsOf(cat);
  return cat.map((r) => ({ ...r, data: { schema: docs[r.id] ?? editedSchema(r, opsOn(ops, r.id), kinds) } }));
}

function editedSchema(r: Stored, own: Op[], kinds: Refs): object {
  if (!own.length) {
    return r.data.schema;
  }

  return identify(editSchema(r.data.schema, own, kinds), r.data.schema, r.id, kinds);
}

function refuseUnknownTargets(cat: Stored[], ops: Op[]): void {
  for (const o of ops) {
    if (!cat.some((r) => r.id === targetName(o))) {
      throw new EngineError('not_found', `no such table or definition: ${targetName(o)}`);
    }
  }
}

function resolveAddedValues(ops: Op[], refs: Refs, edited: Stored[]): void {
  for (const o of ops) {
    if (o.op === 'add' && !('default' in o)) {
      o.default = addedValue(o.schema, refs, edited.find((r) => r.id === targetName(o))!.data.schema);
    }
  }
}

function savedNames(cat: Stored[], docs: Record<string, object>): string[] {
  return Object.keys(docs).filter((d) => !same(docs[d], cat.find((r) => r.id === d)?.data.schema));
}

function targetsOf(r: Stored, planning: Planning): Target[] {
  const def = kindOf(r.id) === 'def';
  const own = opsOn(planning.ops, r.id);
  const uses = def ? [] : rowUses(r, own, planning);
  const untouched = !own.length && !uses.length && !planning.saved.includes(r.id);
  if (untouched && (def || !usesSavedDefinition(r.data.schema, planning))) {
    return [];
  }

  if (!def) {
    objectRoot(r.id, resolve(r.data.schema, planning.refs));
  }

  const rows = uses.map((u) => u[0]);
  const src = uses.map((u) => planning.ops.indexOf(u[1]));
  return [{ name: r.id, uid: r.uid, schema: r.data.schema as object, ops: def ? own : rows, rows, src }];
}

// A definition's ops reach a table's rows at every place that uses it; the table's schema keeps its `$ref`.
function rowUses(r: Stored, own: Op[], planning: Planning): Use[] {
  const shared = planning.shared.flatMap((o) =>
    refPaths(r.data.schema, planning.refs, targetName(o)).map((at): Use => [placed(o, at), o]),
  );
  return [...own.map((o): Use => [o, o]), ...shared];
}

function usesSavedDefinition(s: object, planning: Planning): boolean {
  const defs = planning.saved.filter((d) => kindOf(d) === 'def');
  return defs.some((d) => nodes(s, planning.refs).some((n) => n.owner === d));
}
