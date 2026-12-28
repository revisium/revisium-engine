import type { Built, DefinitionArgs, SaveOptions } from '../../../foundation/types/index.ts';

export const documentOf = (x: object | Built): object => ('schema' in x ? (x.schema as object) : x);

const expectOf = (x: object | Built) => ('schema' in x ? x.expect : undefined);

export const documentSave = (branch: string, name: string, x: object | Built) => ({
  branch,
  op: 'setSchema' as const,
  args: { name, document: documentOf(x) },
});

// The option wins over the version a builder's edit was made from.
export const saveOptions = (x: object | Built, o: SaveOptions = {}): SaveOptions => ({
  ...o,
  expect: o.expect ?? expectOf(x),
});

export function named<O>(a: DefinitionArgs<O>): [string, object | Built, O | undefined] {
  if (typeof a[0] === 'string') {
    return [a[0], a[1] as object, a[2]];
  }
  return [a[0].name, a[0], a[1] as O | undefined];
}
