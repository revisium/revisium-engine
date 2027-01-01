import { EngineError } from '../../../foundation/types/index.ts';
import type { Ctx, Event } from '../../../runtime/plugin-host/index.ts';
import { FIELDS, TABLES, fieldsOf, uidOf } from '../addresses.ts';
import type { Edges } from '../edges.ts';
import { checkReferenceNodes } from './nodes.ts';
import { isDecided } from '../removal/decided-events.ts';
import { repairReferrers } from './removal.ts';
import { retargetLinks } from './retarget.ts';
import { refuseDanglingTargets } from './targets.ts';
import type { Hooks, Of } from './types.ts';

export async function after(h: Hooks, ctx: Ctx, e: Event) {
  if (e.kind === 'rows') {
    await rowsWritten(h, ctx, e);
  }
  if (e.kind === 'row') {
    await rowChanged(h, ctx, e);
  }
  if (e.kind === 'table') {
    await tableChanged(h, ctx, e);
  }
  if (e.kind === 'schema') {
    await schemaChanged(h, ctx, e);
  }
}

async function rowsWritten(h: Hooks, ctx: Ctx, e: Of<'rows'>) {
  await refuseDanglingTargets(ctx, h.edges.targets(e.nodes, e.rows));
  await h.derived.propagate(ctx, e.table, [...(h.old.get(e) ?? []), ...e.rows]);
}

// `before`: the rows a many-row change removes together, verified as one event. A decided removal's referrers are
// its caller's.
async function rowChanged(h: Hooks, ctx: Ctx, e: Of<'row'>) {
  const was = h.old.get(e) ?? e.before ?? [];
  if (!was.length) {
    return;
  }
  const isRemoval = e.to === null;
  if (isRemoval && !isDecided(e)) {
    await repairReferrers(h, ctx, { table: e.table, id: e.id, uids: was.map((r) => r.uid), of: 'row' });
  }
  await h.derived.propagate(ctx, e.table, was, !isRemoval);
}

async function tableChanged(h: Hooks, ctx: Ctx, e: Of<'table'>) {
  if (e.to !== null) {
    await retargetLinks(h.edges, ctx, { from: e.table, to: e.to });
    return;
  }
  await refuseLinkedTable(h.edges, ctx, e.table);
  const dropped = h.dropped.get(e)!;
  const fields = (await fieldsOf(ctx, [dropped])).map((f) => f.addr);
  await repairReferrers(h, ctx, { table: TABLES, id: e.table, uids: [dropped.uid, ...fields], of: 'table' });
}

async function refuseLinkedTable(edges: Edges, ctx: Ctx, table: string) {
  const by = [...new Set((await edges.into(ctx, table)).map((f) => f.table))];
  if (by.length) {
    throw new EngineError(
      'in_use',
      `table ${table} is linked from ${by.join(', ')}`,
      by.map((name) => ({ table: name })),
    );
  }
}

// Fields gone from the table's tree (a definition's: per using table): their references react.
async function schemaChanged(h: Hooks, ctx: Ctx, e: Of<'schema'>) {
  await checkReferenceNodes(ctx, e.table, h.edges.edgesOf(e.nodes));
  if (!e.was) {
    return;
  }
  const uid = (await uidOf(ctx, e.table))!;
  const now = new Set((await fieldsOf(ctx, [{ name: e.table, uid, nodes: e.nodes }])).map((f) => f.addr));
  const was = (await fieldsOf(ctx, [{ name: e.table, uid, nodes: e.was }])).map((f) => f.addr);
  await repairReferrers(h, ctx, { table: FIELDS, id: e.table, uids: was.filter((a) => !now.has(a)), of: 'field' });
}
