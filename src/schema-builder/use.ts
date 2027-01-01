import type { Json, Keys } from './types.ts';

type Change = { schema?: Json; opt?: boolean; indexed?: Keys[] };

// T: the value; O: optional in its object; R: computed by the engine, read-only in the row type. `indexed`: the paths
// below this node marked with `.index()`.
export class Use<T = unknown, O extends boolean = false, R extends boolean = false> {
  declare readonly infer: T;
  declare readonly computed: R;

  constructor(
    readonly schema: Json,
    readonly opt: O,
    readonly indexed: Keys[] = [],
  ) {}

  optional(): Use<T, true, R> {
    return this.copy({ opt: true });
  }

  title(text: string): this {
    return this.set({ title: text });
  }

  description(text: string): this {
    return this.set({ description: text });
  }

  index(): this {
    return this.copy({ indexed: [[]] });
  }

  get node(): Json {
    return this.schema;
  }

  protected set(keywords: Json): any {
    return this.copy({ schema: { ...this.node, ...keywords } });
  }

  protected copy(change: Change): any {
    return Object.assign(Object.create(Object.getPrototypeOf(this)), this, change);
  }
}

export function use<T, R extends boolean = false>(kind: string, args?: Json): Use<T, false, R> {
  const node: Json = { $ref: `builtin:${kind}` };
  if (args) {
    node['x-with'] = args;
  }
  return new Use<T, false, R>(node, false);
}

export type Any = Use<any, boolean, boolean>;

export type Shape = Record<string, Any>;

type Flat<T> = { [K in keyof T]: T[K] } & {};

type KeysOf<S extends Shape, O extends boolean, R extends boolean> = {
  [K in keyof S]: S[K] extends Use<any, O, R> ? K : never;
}[keyof S];

export type Obj<S extends Shape> = Flat<
  { -readonly [K in KeysOf<S, false, false>]: S[K]['infer'] } & {
    -readonly [K in KeysOf<S, true, false>]?: S[K]['infer'];
  } & { readonly [K in KeysOf<S, false, true>]: S[K]['infer'] } & {
    readonly [K in KeysOf<S, true, true>]?: S[K]['infer'];
  }
>;
