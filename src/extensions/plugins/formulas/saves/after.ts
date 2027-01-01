import { isDeepStrictEqual as same } from 'node:util';
import { EngineError } from '../../../../engine/foundation/types/index.ts';
import type { Ctx, Event } from '../../../contract.ts';
import { compile } from '../compile/compile.ts';
import { graph } from '../compile/graph.ts';
import { bad } from '../model/errors.ts';
import { byId, formulasOf } from '../model/kind.ts';
import { worldOf } from '../model/tables-at-point.ts';
import { followed } from './follow.ts';
import { identity } from './identity.ts';
import { renameReadTable } from './rename-table.ts';

type Saved = Extract<Event, { kind: 'schema' }>;

// After a schema save, table change or migration (schemas with their refs resolved, formulas inside definitions too);
// rows: the base recomputes dependants through the read edges.
export async function checkSaved(ctx: Ctx, e: Event) {
  if (e.kind === 'rows' || e.kind === 'row') {
    return;
  }
  if (e.kind === 'table' && e.to) {
    await renameReadTable(ctx, e.table, e.to);
  }
  const w = await worldOf(ctx);
  try {
    graph(w); // cycles across tables
    if (e.kind === 'schema') {
      compile(w, e.table, e);
    }
  } catch (x) {
    throw removedRead(x, e);
  }
  if (e.kind === 'schema') {
    refuseRebound(e);
  }
}

// A text the save left as it was (followed) reads what it read before.
function refuseRebound(e: Saved) {
  const was = byId(e.was ?? []);
  for (const f of formulasOf(e.nodes)) {
    const g = was.get(f.id);
    if (
      g &&
      followed(g.text, g.keys, e.was!, e.ops ?? []) === f.text &&
      identity(e.was!, g.keys, g.text) !== identity(e.nodes, f.keys, f.text)
    ) {
      throw bad(
        `formula ${f.keys.join('.')}: its unchanged expression would read other fields than before (a field added or moved under a name it reads): save the field and the formula separately`,
      );
    }
  }
}

// A formula this save did not write that reads a field no longer there: the save removed a field in use.
function removedRead(x: unknown, e: Event) {
  const [read] = x instanceof EngineError && x.code === 'dangling_ref' ? x.subjects : [];
  const was = byId(e.kind === 'schema' ? (e.was ?? []) : []);
  const written =
    e.kind === 'schema' &&
    read?.table === e.table &&
    formulasOf(e.nodes).some((f) => same(f.keys, read.path) && was.get(f.id)?.text !== f.text);
  if (!read || written) {
    return x;
  }

  return new EngineError('in_use', `a removed field is read by formula ${read.table}.${read.path!.join('.')}`, [read]);
}
