import type { Def } from './definition.ts';
import { indexedIn, keysOf, objectNode } from './shape.ts';
import type { Json } from './types.ts';
import type { Obj, Shape } from './use.ts';

const SEARCH = { kind: 'search' };

export abstract class Root<T> {
  declare readonly infer: T;

  constructor(readonly schema: Json) {}

  index(paths: string[]): this {
    return this.entries([{ fields: paths.map(keysOf) }]);
  }

  search(): this {
    return this.entries([SEARCH]);
  }

  defs(...defs: Def<unknown>[]): this {
    const $defs = { ...this.schema.$defs, ...Object.fromEntries(defs.map((d) => [d.name, d.schema])) };
    return this.root({ ...this.schema, $defs });
  }

  // The engine's normal form of entries (distinct, sorted by their JSON text): a stored document reads back the same.
  protected entries(add: Json[], keep = (_: Json) => true): this {
    const byText = new Map(
      [...(this.schema['x-indexes'] ?? []).filter(keep), ...add].map((e) => [JSON.stringify(e), e]),
    );
    const all = [...byText.keys()].sort().map((k) => byText.get(k));
    const { 'x-indexes': _, ...rest } = this.schema;
    return this.root(all.length ? { ...rest, 'x-indexes': all } : rest);
  }

  protected root(schema: Json): this {
    return Object.assign(Object.create(Object.getPrototypeOf(this)), this, { schema });
  }
}

export class Table<T> extends Root<T> {
  static of<S extends Shape>(shape: S): Table<Obj<S>> {
    return new Table<Obj<S>>(objectNode(shape)).entries(indexedIn(shape).map((keys) => ({ fields: [keys] })));
  }
}
