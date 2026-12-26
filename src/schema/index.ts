// Schema builder: a script writes a table schema with objects and chaining; the result is always the plain JSON
// Schema document the engine accepts (createTable, setSchema, createDefinition). Each method sets one keyword. The builder
// never writes `x-id` (the engine issues it) nor `x-order` (the engine takes the declaration order). `s.edit` changes a
// stored document as read, so every node keeps its identity and the engine derives the migration. The builder never calls
// the engine, and imports nothing of it at run time. The engine's methods take a builder object as it is (a table as
// `{ schema }`, a definition or an edit as `{ name, schema }`, an edit with the version it was made from as `expect`).
import type { Named, SchemaInfo } from '../engine/foundation/types/types.ts';

type Json = Record<string, any>;
type Keys = string[];
type Scalar = string | number | boolean;
type Pair = { table: string; row: string };
// A reference's options (the arguments of its kind): `nullable` admits null, `onRemove` is what a referrer gets when its
// target row goes, `default` a value of the field.
type Options<V, N extends boolean> = {
  nullable?: N;
  onRemove?: 'restrict' | 'clear' | 'remove-item';
  default?: V | null;
};
type Nullable<V, N extends boolean> = V | (N extends true ? null : never);
// A file field as read (File@3, the files plugin's current release); a write sends `{ fileId }`, the plugin keeps the rest.
// `width` and `height` are 0 for a file that is not an image; its extension is the end of `fileName`.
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

const MIN: Json = { string: 'minLength', array: 'minItems' },
  MAX: Json = { string: 'maxLength', array: 'maxItems' };
const SEARCH = { kind: 'search' };

// One node of a schema and what its value is: T (type only), optional in its object (O), computed by the engine (R: a
// formula or a system field, read-only in the row type). `indexed`: paths below this node marked with `.index()`. A `$ref`
// replaces its node: a use (a kind, a definition) takes only these chainers; a plain node is a `Field`.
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
  // An `x-indexes` entry of the table holding this field (one field; s.table(...).index([...]) for several).
  index(): this {
    return this.copy({ indexed: [[]] });
  }
  // The node a use of this field writes (a definition's: its `$ref`).
  get node(): Json {
    return this.schema;
  }

  protected set(keywords: Json): any {
    return this.copy({ schema: { ...this.node, ...keywords } });
  }
  protected copy(change: { schema?: Json; opt?: boolean; indexed?: Keys[] }): any {
    return Object.assign(Object.create(Object.getPrototypeOf(this)), this, change);
  }
}
const use = <T, R extends boolean = false>(kind: string, args?: Json) =>
  new Use<T, false, R>({ $ref: `builtin:${kind}`, ...(args && { 'x-with': args }) }, false);

export class Field<T = unknown, O extends boolean = false, R extends boolean = false> extends Use<T, O, R> {
  default(value: T): this {
    return this.set({ default: value });
  }
  override optional(): Field<T, true, R> {
    return this.copy({ opt: true });
  }

  // `type: [T, "null"]` (an enum gets null among its values); a union gets a null arm. A `$ref` cannot be widened.
  nullable(): Field<T | null, O, R> {
    const n = this.node;
    if (Array.isArray(n.oneOf)) return this.set({ oneOf: [...n.oneOf, { type: 'null' }] });
    if (typeof n.type !== 'string')
      throw new Error(`nullable: only a node with one type or a union (${JSON.stringify(n)})`);
    return this.set({ type: [n.type, 'null'], ...(n.enum ? { enum: [...n.enum, null] } : {}) });
  }
  // minLength / minItems / minimum by the node's type; max the same.
  min(bound: number): this {
    return this.set({ [MIN[this.baseType()] ?? 'minimum']: bound });
  }
  max(bound: number): this {
    return this.set({ [MAX[this.baseType()] ?? 'maximum']: bound });
  }
  gt(bound: number): this {
    return this.set({ exclusiveMinimum: bound });
  }
  lt(bound: number): this {
    return this.set({ exclusiveMaximum: bound });
  }
  pattern(re: string | RegExp): this {
    return this.set({ pattern: typeof re === 'string' ? re : re.source });
  }
  // The field computed by `expression` (builtin:Formula): this node, a scalar's, is its result; title and description stay.
  formula(this: Field<Scalar | null, O, false>, expression: string): Use<T, O, true> {
    const { title, description, ...result } = this.node;
    const notes = { ...(title !== undefined && { title }), ...(description !== undefined && { description }) };
    return new Use({ ...use('Formula', { result, expression }).schema, ...notes }, this.opt, this.indexed);
  }
  // A parameter of a definition (a slot, declared by `s.def`): a use binds it with `def.with({ name: field })` (x-with).
  param(name: string): this {
    return this.set({ 'x-param': name });
  }
  private baseType(): string {
    return [this.node.type].flat()[0];
  }
}

type Any = Use<any, boolean, boolean>;
type Shape = Record<string, Any>;
type Flat<T> = { [K in keyof T]: T[K] } & {};
type KeysOf<S extends Shape, O extends boolean, R extends boolean> = {
  [K in keyof S]: S[K] extends Use<any, O, R> ? K : never;
}[keyof S];
// The value of an object: optional members `?`, computed ones readonly.
export type Obj<S extends Shape> = Flat<
  { -readonly [K in KeysOf<S, false, false>]: S[K]['infer'] } & {
    -readonly [K in KeysOf<S, true, false>]?: S[K]['infer'];
  } & { readonly [K in KeysOf<S, false, true>]: S[K]['infer'] } & {
    readonly [K in KeysOf<S, true, true>]?: S[K]['infer'];
  }
>;

const field = <T, R extends boolean = false>(schema: Json, indexed: Keys[] = []) =>
  new Field<T, false, R>(schema, false, indexed);
const nodesOf = (fields: Record<string, Any>) =>
  Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.node]));
const required = (shape: Shape) => Object.keys(shape).filter((k) => !shape[k].opt);
const objectNode = (shape: Shape) => ({
  type: 'object',
  properties: nodesOf(shape),
  required: required(shape),
  additionalProperties: false,
});
const under = (seg: string, f: Any) => f.indexed.map((keys) => [seg, ...keys]);
const indexedIn = (shape: Shape) => Object.entries(shape).flatMap(([k, f]) => under(k, f));
const sys = (kind: 'createdAt' | 'updatedAt' | 'id' | 'version') => () => use<string, true>(kind);
// A path in the text form ('a', 'a.b', 'a[]', 'a[].b') as the list of keys the engine stores ('*' = array items).
const keysOf = (path: string): Keys => path.replaceAll('[]', '.*').split('.');

// A shared definition: `project.createDefinition(branch, def)` (`schema`: its document); a use, as a field or array items,
// is its `$ref` (`project:<name>`), with arguments `def.with({ ... })`; a chained method makes such a use. A local one:
// `s.table(...).defs(def)`, used by `s.local(def)`.
export class Def<T> extends Use<T> {
  constructor(
    readonly name: string,
    schema: Json,
  ) {
    super(schema, false);
  }

  override get node(): Json {
    return { $ref: `project:${this.name}` };
  }
  with(args?: Record<string, Any>): Use<T> {
    return new Use<T>({ ...this.node, ...withArgs(args) }, false);
  }
  protected override copy(change: { schema?: Json; opt?: boolean; indexed?: Keys[] }): any {
    return Object.assign(this.with(), change);
  }
}
const withArgs = (args?: Record<string, Any>) => (args ? { 'x-with': nodesOf(args) } : {});
// A definition's body with the slots it marks (`.param(name)`) declared in its `x-params`.
const slotsOf = (n: unknown): string[] =>
  Object.entries(n && typeof n === 'object' ? n : {}).flatMap(([k, v]) => (k === 'x-param' ? [v] : slotsOf(v)));
const declaring = (body: Json) => {
  const slots = slotsOf(body).map((k) => [k, { 'x-slot': true }]);
  return slots.length ? { ...body, 'x-params': { properties: Object.fromEntries(slots) } } : body;
};

// A table document and the edit of a stored one share the root-level keywords: `x-indexes` and `$defs`.
abstract class Root<T> {
  declare readonly infer: T;
  constructor(readonly schema: Json) {}

  // One `x-indexes` entry over these fields (text paths), in key order.
  index(paths: string[]): this {
    return this.entries([{ fields: paths.map(keysOf) }]);
  }
  // The search entry: the row's string and number values (`project.search`).
  search(): this {
    return this.entries([SEARCH]);
  }
  defs(...defs: Def<unknown>[]): this {
    return this.root({
      ...this.schema,
      $defs: { ...this.schema.$defs, ...Object.fromEntries(defs.map((d) => [d.name, d.schema])) },
    });
  }

  // Entries kept in the engine's normal form (distinct, sorted by their JSON text), so a stored document reads back the same.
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

// The stored document of a table or definition (with the engine's x-ids) changed by name; paths in the text form ('a.b'
// inside an object). What is not touched keeps its node as stored, so its identity: a move carries values, a changed field
// keeps its id.
export class Editor extends Root<unknown> {
  // The node at `path` put at `to`, under any parent (as the op `move`), required as it was; under the same parent it keeps
  // its place.
  move(path: string, to: string): this {
    const [from, into] = [keysOf(path), keysOf(to)];
    const name = into.at(-1)!;
    if (String(from.slice(0, -1)) === String(into.slice(0, -1)))
      return this.at(path, (parent, was) => {
        parent.properties = rekey(parent.properties, was, name);
        parent.required = (parent.required ?? []).map((k: string) => (k === was ? name : k));
      });
    let node: Json = {},
      required = false;
    return this.at(path, (parent, was) => {
      node = parent.properties?.[was] ?? missing(path);
      required = (parent.required ?? []).includes(was);
      delete parent.properties[was];
      parent.required = (parent.required ?? []).filter((k: string) => k !== was);
    }).at(to, (parent) => {
      parent.properties = { ...parent.properties, [name]: node };
      if (required) parent.required = [...(parent.required ?? []), name];
    });
  }
  add(path: string, f: Any): this {
    return this.at(path, (parent, name) => put(parent, name, f)).indexes(path, f);
  }
  remove(path: string): this {
    const gone = (e: Json) => !e.fields?.some((keys: Keys) => keysOf(path).every((k, i) => keys[i] === k));
    return this.at(path, (parent, name) => {
      delete parent.properties[name];
      parent.required = (parent.required ?? []).filter((k: string) => k !== name);
    }).entries([], gone);
  }
  // `fn` gets the stored node (optional when not required) and returns its new form; the node keeps its x-id, so a new type
  // is a cast, new constraints a constraint change.
  change(path: string, fn: (f: Field<unknown, boolean>) => Any): this {
    let changed: Any | undefined;
    return this.at(path, (parent, name) => {
      const was = parent.properties?.[name] ?? missing(path);
      changed = fn(new Field(was, !(parent.required ?? []).includes(name)));
      put(parent, name, changed, was['x-id']);
    }).indexes(path, changed!);
  }

  // Edit a copy at the parent of `path`.
  private at(path: string, edit: (parent: Json, name: string) => void): this {
    const doc = structuredClone(this.schema),
      keys = keysOf(path),
      name = keys.pop()!;
    edit(
      keys.reduce(
        (n, k) => (k === '*' ? (n.items ?? n.additionalProperties) : n.properties?.[k]) ?? missing(path),
        doc,
      ),
      name,
    );
    return this.root(doc);
  }
  // A field put at `path` with `.index()` marks brings their entries.
  // oxlint-disable-next-line no-unused-private-class-members -- called on `this` through the chain (.at(...).indexes(...))
  private indexes(path: string, f: Any): this {
    return this.entries(f.indexed.map((keys) => ({ fields: [[...keysOf(path), ...keys]] })));
  }
}
const missing = (path: string): never => {
  throw new Error(`schema edit: no such field ${path}`);
};
const rekey = (props: Json, from: string, to: string) => {
  if (!(from in props)) missing(from);
  return Object.fromEntries(Object.entries(props).map(([k, v]) => [k === from ? to : k, v]));
};
// The field `name` of an object node set to f's node (`id`: the identity it keeps), required (in its place) unless optional.
const put = (parent: Json, name: string, f: Any, id?: string) => {
  parent.properties[name] = { ...structuredClone(f.node), ...(id ? { 'x-id': id } : {}) };
  const listed: string[] = parent.required ?? [],
    wasRequired = listed.includes(name),
    others = listed.filter((k) => k !== name);
  parent.required = f.opt ? others : wasRequired ? listed : [...others, name];
};

// A document as read (`schema()`, `definition()`) edited by `fn`: what `setSchema` or `setDefinition` takes, made from the
// version read (`expect`: a save after another one is refused, conflict). One migration step, derived by node identity.
const edit = (read: SchemaInfo, fn: (e: Editor) => Editor): Named => ({
  name: read.name,
  schema: fn(new Editor(read.schema as Json)).schema,
  expect: read.version,
});

export const s = {
  string: () => field<string>({ type: 'string' }),
  number: () => field<number>({ type: 'number' }),
  integer: () => field<number>({ type: 'integer' }),
  boolean: () => field<boolean>({ type: 'boolean' }),
  enum: <const V extends readonly (string | number)[]>(values: V) =>
    field<V[number]>({ type: typeof values[0] === 'number' ? 'number' : 'string', enum: [...values] }),
  literal: <const V extends Scalar>(value: V) => field<V>({ const: value }),
  array: <F extends Any>(items: F) => field<F['infer'][]>({ type: 'array', items: items.node }, under('*', items)),
  object: <S extends Shape>(shape: S) => field<Obj<S>>(objectNode(shape), indexedIn(shape)),
  dictionary: <F extends Any>(values: F) =>
    field<Record<string, F['infer']>>({ type: 'object', additionalProperties: values.node }),
  // A union as the dialect has it: `oneOf` arms (by kind, or objects told apart by a `literal` tag); no plugin keyword inside.
  union: <F extends Any[]>(arms: F) => field<F[number]['infer']>({ oneOf: arms.map((a) => a.node) }),
  // A link to a row of one table (builtin:Link), or of one of several, `{ table, row }` (builtin:LinkPair: a list is a pair).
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
      declaring(body instanceof Field ? body.node : objectNode(body as Shape)),
    ),
  // A ref into the table's own `$defs`; by name (untyped) for a recursive one.
  local: <D extends Def<any> | string>(def: D, args?: Record<string, Any>) =>
    new Use<D extends Def<infer T> ? T : unknown>(
      { $ref: `#/$defs/${typeof def === 'string' ? def : def.name}`, ...withArgs(args) },
      false,
    ),
  table: Table.of,
  edit,
};
// `s.Infer<typeof t>`: the row (value) type of a table, field or definition.
export declare namespace s {
  type Infer<X extends { infer: unknown }> = X['infer'];
}
