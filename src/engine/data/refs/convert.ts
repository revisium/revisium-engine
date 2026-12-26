// A migration step's conversion of stored values per field (`was` → `now` trees, `ops` = the table's row ops): a field
// that becomes a value edge has its names encoded, one that stops being one is decoded to the names of that moment; a
// kept one is untouched (a new target table: verified when the rows pass the write path).
import { EngineError, type LogOp } from '../../foundation/types/types.ts';
import { followOps, samePath } from '../../foundation/kit/data.ts';
import type { Ctx } from '../../runtime/plugin-host/plugin.ts';
import type { Node } from '../../foundation/schema-model/tree.ts';
import { uidOf, type Edge, type Edges } from './edges.ts';

export async function convert(edges: Edges, ctx: Ctx, was: Node[], now: Node[], ops: LogOp[]): Promise<LogOp[]> {
  const followed = (e: Edge) => {
    const keys = followOps(e.keys, ops); // where the step's ops move the field; none: it is removed
    return keys ? [{ ...e, keys }] : [];
  };
  const before = edges.edgesOf(was).flatMap(followed);
  const after = edges.edgesOf(now);
  const same = (a: Edge) => (b: Edge) => samePath(a.keys, b.keys) && a.pair === b.pair;
  const kept = (e: Edge, ns: Node[]) => ns.some((n) => !!n.path && samePath(n.path, e.keys)); // a pair on a field with data: refused below
  const added = after.filter((a) => !before.some(same(a)));
  const removed = before.filter((b) => !after.some(same(b)));
  const onData = [...added.filter((a) => kept(a, was) || a.of), ...removed.filter((b) => kept(b, now))];
  const pairOrField = onData.find((e) => e.pair || e.of);
  if (pairOrField)
    throw new EngineError(
      'unsupported',
      `a field becomes or stops being a pair of table and row, or a field reference: ${pairOrField.field}`,
    );
  return [
    ...(await Promise.all(
      added.map(async (a): Promise<LogOp> => ({
        op: 'encode',
        id: a.schema['x-id'],
        path: a.keys,
        target: (await uidOf(ctx, a.target))!,
      })),
    )),
    ...removed.map((b): LogOp => ({ op: 'decode', id: b.schema['x-id'], path: b.keys })),
  ];
}
