import type { Path } from '../../foundation/types/types.ts';
import { underPattern } from '../../foundation/kit/data.ts';
import type { Edges } from '../../data/refs/index.ts';

type Nodes = Parameters<Edges['pairOf']>[0];

// A field merged and compared as one value: a union value, or a pair {table, row}.
export const unitIn = (edges: Edges, ns: Nodes) => (path: Path) =>
  ns.some((n) => n.schema.oneOf && n.path && n.path.length === path.length && underPattern(path, n.path)) ||
  edges.pairOf(ns, path)?.length === path.length;
