import { Def, declaringSlots, withArgs } from './definition.ts';
import { edit } from './editor.ts';
import { Field, field } from './field.ts';
import { Table } from './table.ts';
import { indexedIn, indexedUnder, objectNode } from './shape.ts';
import type { Scalar } from './types.ts';
import { Use, use, type Any, type Obj, type Shape } from './use.ts';

type Pair = { table: string; row: string };

type Options<V, N extends boolean> = {
  nullable?: N;
  onRemove?: 'restrict' | 'clear' | 'remove-item';
  default?: V | null;
};

type Nullable<V, N extends boolean> = V | (N extends true ? null : never);

// File@3 as read, the files plugin's current release: a write sends `{ fileId }`, the plugin keeps the rest.
export type File = {
  fileId: string;
  readonly status: 'pending' | 'uploaded';
  readonly url: string;
  readonly size: number;
  readonly mimeType: string;
  readonly hash: string;
  readonly fileName: string;
  readonly width: number;
  readonly height: number;
};

type SysKind = 'createdAt' | 'updatedAt' | 'id' | 'version';

const sys = (kind: SysKind) => () => use<string, true>(kind);

export const s = {
  string: () => field<string>({ type: 'string' }),
  number: () => field<number>({ type: 'number' }),
  integer: () => field<number>({ type: 'integer' }),
  boolean: () => field<boolean>({ type: 'boolean' }),
  enum: <const V extends readonly (string | number)[]>(values: V) =>
    field<V[number]>({ type: typeof values[0] === 'number' ? 'number' : 'string', enum: [...values] }),
  literal: <const V extends Scalar>(value: V) => field<V>({ const: value }),
  array: <F extends Any>(items: F) =>
    field<F['infer'][]>({ type: 'array', items: items.node }, indexedUnder('*', items)),
  object: <S extends Shape>(shape: S) => field<Obj<S>>(objectNode(shape), indexedIn(shape)),
  dictionary: <F extends Any>(values: F) =>
    field<Record<string, F['infer']>>({ type: 'object', additionalProperties: values.node }),
  union: <F extends Any[]>(arms: F) => field<F[number]['infer']>({ oneOf: arms.map((a) => a.node) }),
  link: <To extends string | string[], N extends boolean = false>(
    to: To,
    o: Options<To extends string ? string : Pair, N> = {},
  ) => use<Nullable<To extends string ? string : Pair, N>>(typeof to === 'string' ? 'Link' : 'LinkPair', { to, ...o }),
  tableRef: <N extends boolean = false>(o: Options<string, N> = {}) =>
    use<Nullable<string, N>>('TableRef', Object.keys(o).length ? o : undefined),
  fieldRef: <N extends boolean = false>(of: string, o: Options<string, N> = {}) =>
    use<Nullable<string, N>>('FieldRef', { of, ...o }),
  file: () => use<File>('File'),
  sys: { createdAt: sys('createdAt'), updatedAt: sys('updatedAt'), id: sys('id'), version: sys('version') },
  def: <B extends Shape | Any>(name: string, body: B) =>
    new Def<B extends Any ? B['infer'] : B extends Shape ? Obj<B> : never>(
      name,
      declaringSlots(body instanceof Field ? body.node : objectNode(body as Shape)),
    ),
  // By name (untyped) for a recursive definition.
  local: <D extends Def<any> | string>(def: D, args?: Record<string, Any>) =>
    new Use<D extends Def<infer T> ? T : unknown>(
      { $ref: `#/$defs/${typeof def === 'string' ? def : def.name}`, ...withArgs(args) },
      false,
    ),
  table: Table.of,
  edit,
};

export declare namespace s {
  type Infer<X extends { infer: unknown }> = X['infer'];
}
