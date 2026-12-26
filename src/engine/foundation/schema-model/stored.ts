// The stored view of a schema: system fields (x-sys) are shown on read, never stored.
import { EngineError } from '../types/types.ts';
import { plain } from '../kit/data.ts';
import { nodes, type Node } from './tree.ts';

// System fields (plugins/system): a node with `x-sys` shows a fact of the row version and is never stored; three of them
// are columns of the version (versions store/tokens.ts), `version` is computed on read. A projection-only parent (an object whose
// every property is a system field or such a parent, not nullable) is never stored either: both are `projected` (node `n`
// of tree `ns`: a node's own schema keeps its refs, its children are read from the tree).
export const SYS = 'x-sys',
  COLUMN: Record<string, string> = { createdAt: 'created', updatedAt: 'updated', id: 'id' };
export function projected(ns: Node[], n?: Node): boolean {
  const kids = ns.filter((c) => c.parent === n && c.via === 'properties');
  return (
    !!n &&
    (SYS in n.schema ||
      (![n.schema.type].flat().includes('null') && kids.length > 0 && kids.every((c) => projected(ns, c))))
  );
}
// The column a node shows; none for a plain node; `builtin:version` cannot be compared (unsupported).
export const columnOf = (s: any): string | undefined =>
  !plain(s) || !(SYS in s) ? undefined : (COLUMN[s[SYS]] ?? sysRefused(`${s[SYS]} is computed on read`));
const sysRefused = (why: string): never => {
  throw new EngineError('unsupported', `system field: ${why}`);
};
// A mixed parent of a system field (stored without it) may carry only these, besides `x-` keywords.
const MIXED = [
  'type',
  'properties',
  'required',
  'additionalProperties',
  'title',
  'description',
  '$defs',
  '$schema',
  '$id',
];

// The stored view of a resolved schema (rows are validated in it): every projected member left out of `properties` and
// `required`; a constraint on a parent that keeps other members is refused.
export function storedView(resolved: any): any {
  const s = structuredClone(resolved);
  const ns = nodes(s);
  for (const { schema: n } of ns)
    for (const [k, p] of Object.entries(
      plain(n.properties) &&
        !projected(
          ns,
          ns.find((x) => x.schema === n),
        )
        ? n.properties
        : {},
    )) {
      if (
        !projected(
          ns,
          ns.find((x) => x.schema === p),
        )
      )
        continue;
      const odd = Object.keys(n).find((x) => !x.startsWith('x-') && !MIXED.includes(x));
      if (odd) sysRefused(`${odd} on an object holding ${k}`);
      delete n.properties[k];
      if (Array.isArray(n.required)) n.required = n.required.filter((r: string) => r !== k);
    }
  return s;
}
