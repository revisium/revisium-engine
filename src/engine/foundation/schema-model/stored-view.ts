import { EngineError } from '../types/index.ts';
import { plain } from '../row-data/index.ts';
import type { Node } from './types.ts';
import { nodes } from './walk.ts';

export const SYS = 'x-sys';

export const COLUMN: Record<string, string> = { createdAt: 'created', updatedAt: 'updated', id: 'id' };

// Besides `x-` keywords, all a mixed parent of a system field (stored without it) may carry.
const MIXED = new Set([
  'type',
  'properties',
  'required',
  'additionalProperties',
  'title',
  'description',
  '$defs',
  '$schema',
  '$id',
]);

// A node's own schema keeps its refs; its children are read from the tree `ns`.
export function projected(ns: Node[], n?: Node): boolean {
  if (!n) {
    return false;
  }
  if (SYS in n.schema) {
    return true;
  }
  const members = ns.filter((c) => c.parent === n && c.via === 'properties');
  const nullable = [n.schema.type].flat().includes('null');
  return !nullable && members.length > 0 && members.every((c) => projected(ns, c));
}

export function columnOf(s: any): string | undefined {
  if (!plain(s) || !(SYS in s)) {
    return undefined;
  }
  return COLUMN[s[SYS]] ?? refuseSystemField(`${s[SYS]} is computed on read`);
}

export function storedView(resolved: any): any {
  const s = structuredClone(resolved);
  const ns = nodes(s);
  const nodeOf = firstNodeOf(ns);
  for (const { schema: n } of ns) {
    if (plain(n.properties) && !projected(ns, nodeOf.get(n))) {
      leaveOutProjected(n, ns, nodeOf);
    }
  }
  return s;
}

function leaveOutProjected(n: any, ns: Node[], nodeOf: Map<unknown, Node>): void {
  for (const [k, p] of Object.entries(n.properties)) {
    if (!projected(ns, nodeOf.get(p))) {
      continue;
    }
    const odd = Object.keys(n).find((x) => !x.startsWith('x-') && !MIXED.has(x));
    if (odd) {
      refuseSystemField(`${odd} on an object holding ${k}`);
    }
    delete n.properties[k];
    if (Array.isArray(n.required)) {
      n.required = n.required.filter((r: string) => r !== k);
    }
  }
}

function firstNodeOf(ns: Node[]): Map<unknown, Node> {
  const nodeOf = new Map<unknown, Node>();
  for (const n of ns) {
    if (!nodeOf.has(n.schema)) {
      nodeOf.set(n.schema, n);
    }
  }
  return nodeOf;
}

function refuseSystemField(why: string): never {
  throw new EngineError('unsupported', `system field: ${why}`);
}
