import { createHash, type Hash } from 'node:crypto';
import { EngineError } from '../../foundation/types/types.ts';
import type { Node } from '../../foundation/schema-model/tree.ts';
import type { Plugin } from '../../runtime/plugin-host/index.ts';
import { BUILTIN, kindOf } from '../../data/tables/catalog.ts';
import type { Edges } from '../../data/refs/edges.ts';

// 3 holds documents in the written form where links, references and formulas are kinds (an older package is refused).
export const PACKAGE = 3;

export const digestOf = (hash: Hash) => 'sha256:' + hash.digest('hex');

export const sha = (x: string | Buffer) => digestOf(createHash('sha256').update(x));

export function lineKind(id: string) {
  if (id.startsWith(BUILTIN)) {
    return 'builtin';
  }

  if (kindOf(id) === 'def') {
    return 'definition';
  }

  return 'table';
}

export const piecePath = (table: string, n: number) =>
  `rows/${encodeURIComponent(table)}/${String(n).padStart(5, '0')}.ndjson`;

export const assetsIn = (plugins: Plugin[], nodes: Node[], data: unknown) =>
  plugins.flatMap((pl) => pl.assets?.(nodes, data) ?? []);

// A field reference holds a field's path inside the package: with a property named `a.b` or `a[]` that path is ambiguous,
// so a package (export and import alike) that has both is refused.
export function ambiguous(edges: Edges, tables: { name: string; nodes: Node[] }[]) {
  if (!tables.some((t) => edges.edgesOf(t.nodes).some((e) => e.of))) {
    return;
  }

  for (const t of tables) {
    const n = t.nodes.find((x) => x.path?.some((k) => k.includes('.') || k.endsWith('[]')));
    if (n) {
      throw new EngineError(
        'unsupported',
        `${t.name}: property ${n.path!.at(-1)} beside a field reference (its path would be ambiguous)`,
        [{ table: t.name }],
      );
    }
  }
}
