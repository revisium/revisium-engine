import type { ReadEdge } from '../../runtime/plugin-host/index.ts';

// `name` and every table that reads it, directly or through others: stale while its recompute is pending.
export function readers(edges: ReadEdge[], name: string, out = new Set([name])): Set<string> {
  for (const u of edges) {
    const newReader = !out.has(u.table) && reads(u, name);
    if (!newReader) {
      continue;
    }
    out.add(u.table);
    readers(edges, u.table, out);
  }

  return out;
}

const reads = (u: ReadEdge, name: string) => u.back?.table === name || u.hops.some((h) => h.to === name);
