import { EngineError, type LogOp } from '../../foundation/types/index.ts';
import { followOps, samePath } from '../../foundation/row-data/index.ts';
import type { Node } from '../../foundation/schema-model/index.ts';
import type { Ctx } from '../../runtime/plugin-host/index.ts';
import { uidOf } from './addresses.ts';
import type { Edge, Edges } from './edges.ts';

type Trees = { was: Node[]; now: Node[] };

// A migration step's conversion of stored values per field (`ops`: the table's row ops): a field that becomes a value
// edge has its names encoded, one that stops being one is decoded to the names of that moment. A kept one is untouched:
// a new target table is verified when the rows pass the write path.
export async function convert(edges: Edges, ctx: Ctx, trees: Trees, ops: LogOp[]): Promise<LogOp[]> {
  const { added, removed } = changedEdges(edges, trees, ops);
  refusePairOrFieldOnData(trees, added, removed);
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

function changedEdges(edges: Edges, { was, now }: Trees, ops: LogOp[]) {
  // Where the step's ops move the field; none: it is removed.
  const followed = (e: Edge) => {
    const keys = followOps(e.keys, ops);
    return keys ? [{ ...e, keys }] : [];
  };
  const before = edges.edgesOf(was).flatMap(followed);
  const after = edges.edgesOf(now);
  const same = (a: Edge) => (b: Edge) => samePath(a.keys, b.keys) && a.pair === b.pair;
  return { added: after.filter((a) => !before.some(same(a))), removed: before.filter((b) => !after.some(same(b))) };
}

// A field with data that becomes or stops being a pair, and a new field reference, are refused.
function refusePairOrFieldOnData({ was, now }: Trees, added: Edge[], removed: Edge[]) {
  const kept = (e: Edge, ns: Node[]) => ns.some((n) => !!n.path && samePath(n.path, e.keys));
  const onData = [...added.filter((a) => kept(a, was) || a.of), ...removed.filter((b) => kept(b, now))];
  const pairOrField = onData.find((e) => e.pair || e.of);
  if (pairOrField) {
    throw new EngineError(
      'unsupported',
      `a field becomes or stops being a pair of table and row, or a field reference: ${pairOrField.field}`,
    );
  }
}
