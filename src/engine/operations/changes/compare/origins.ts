import { isDeepStrictEqual as same } from 'node:util';
import type { Path } from '../../../foundation/types/index.ts';
import { underPattern } from '../../../foundation/row-data/index.ts';
import { fields, type Node } from '../../../foundation/schema-model/index.ts';
import { rowsAt } from '../../../versioning/versions/index.ts';
import { repair } from '../../../data/refs/index.ts';
import { valueAt } from './points.ts';
import type { Reading } from './reading.ts';
import type { Sides } from './aligned.ts';

export type OriginOf = (uid: string, p: Path) => string;

export async function originsOf(reading: Reading, sides: Sides): Promise<OriginOf> {
  const cleared = await clearedOfGone(reading, sides);
  const computed = derivedPaths(reading, sides.ns);
  return (uid, p) => {
    if (!reading.forward || !sides.aligned) {
      return 'unknown';
    }

    if (computed.some((k) => underPattern(p, k))) {
      return 'formula';
    }

    const now = valueAt(sides.b.get(uid), p);
    if (same(valueAt(sides.full.get(uid), p), now)) {
      return 'migration';
    }

    return same(valueAt(cleared(sides.full.get(uid)), p), now) ? 'removal' : 'authored';
  };
}

// The row as the removal policies leave it when the rows it references are gone at `to`.
async function clearedOfGone(reading: Reading, sides: Sides): Promise<(data: unknown) => unknown> {
  const { edges } = reading.engine;
  const rows = [...sides.full.values()].map((data) => ({ data }));
  const held = [...new Set(edges.targets(sides.ns, rows).flatMap((x) => x.ids))];
  const live = await rowsAt(reading.q, reading.to, held);
  const gone = new Set(held.filter((h) => !live.get(h)?.id));
  const policies = edges.edgesOf(sides.ns).filter((e) => e.on !== 'restrict');
  return (data) =>
    policies.reduce(
      repair((v) => gone.has(v) || gone.has(v?.row)),
      data,
    );
}

function derivedPaths(reading: Reading, ns: Node[]): Path[] {
  const derived = reading.engine.plugins.filter((p) => p.derived);
  return derived.flatMap((p) => fields(ns, p.keyword).map((f) => f.keys));
}
