import type { Path } from '../types/index.ts';
import type { Field, Node } from './types.ts';

export const typesOf = (s: any): string[] =>
  [s?.type ?? s?.oneOf?.map((a: any) => a.type)].flat().filter((t) => t !== 'null');

export const format = (p: Path) => p.reduce(withSegment, '');

function withSegment(path: string, k: string): string {
  if (k === '*') {
    return `${path}[]`;
  }
  return path ? `${path}.${k}` : k;
}

export const segments = (path: string): Path => path.replaceAll('[]', '.*').split('.');

export const fields = (ns: Node[], keyword: string): Field[] =>
  ns.flatMap((n) =>
    n.path && keyword in n.schema
      ? [{ path: format(n.path), keys: n.path, value: n.schema[keyword], schema: n.schema }]
      : [],
  );
