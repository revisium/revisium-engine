import type { LogOp } from '../../../foundation/types/index.ts';
import { ID, type Node } from '../../../foundation/schema-model/index.ts';

const site = (n: Node) => [...(n.site ?? []), n.schema[ID]].join('/');

// A kept field that gains or loses a derived keyword is marked by its use site; `was` freezes the use it stopped being.
export function markers(keywords: string[], was: Node[], now: Node[]): LogOp[] {
  const old = new Map(was.map((n) => [site(n), n]));
  const kept = now.filter((n) => n.path && old.has(site(n)));
  return kept.flatMap((n) => {
    const before = old.get(site(n))!;
    const toggled = keywords.filter((k) => k in n.schema !== k in before.schema);
    return toggled.map((k) => markerOf(n, k, before));
  });
}

function markerOf(n: Node, keyword: string, before: Node): LogOp {
  const marker: LogOp = { op: 'derived', id: n.schema[ID], path: n.path!, on: keyword in n.schema };
  if (!marker.on) {
    marker.was = before.use;
  }

  return marker;
}
