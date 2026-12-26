import type { Named, SchemaInfo } from '../engine/foundation/types/types.ts';
import { Field } from './field.ts';
import { Root } from './root.ts';
import { keysOf } from './shape.ts';
import type { Json, Keys } from './types.ts';
import type { Any } from './use.ts';

type EditAt = (parent: Json, name: string) => void;

// Paths in the text form. An untouched node keeps its node as stored, so its identity: a move carries values, a changed
// field keeps its x-id.
export class Editor extends Root<unknown> {
  move(path: string, to: string): this {
    const [from, into] = [keysOf(path), keysOf(to)];
    if (String(from.slice(0, -1)) === String(into.slice(0, -1))) {
      return this.at(path, renamed(into.at(-1)!));
    }
    const moved = { node: {} as Json, required: false };
    return this.at(path, takenOut(path, moved)).at(to, putIn(into.at(-1)!, moved));
  }

  add(path: string, f: Any): this {
    return this.at(path, (parent, name) => putField(parent, name, f)).indexes(path, f);
  }

  remove(path: string): this {
    const naming = (e: Json) => e.fields?.some((keys: Keys) => keysOf(path).every((k, i) => keys[i] === k));
    return this.at(path, (parent, name) => {
      delete parent.properties[name];
      parent.required = (parent.required ?? []).filter((k: string) => k !== name);
    }).entries([], (e) => !naming(e));
  }

  change(path: string, fn: (f: Field<unknown, boolean>) => Any): this {
    let changed: Any | undefined;
    return this.at(path, (parent, name) => {
      const was = parent.properties?.[name] ?? missing(path);
      changed = fn(new Field(was, !(parent.required ?? []).includes(name)));
      putField(parent, name, changed, was['x-id']);
    }).indexes(path, changed!);
  }

  private at(path: string, edit: EditAt): this {
    const doc = structuredClone(this.schema);
    const keys = keysOf(path);
    const name = keys.pop()!;
    edit(parentAt(doc, keys, path), name);
    return this.root(doc);
  }

  // oxlint-disable-next-line no-unused-private-class-members -- called on `this` through the chain (.at(...).indexes(...))
  private indexes(path: string, f: Any): this {
    return this.entries(f.indexed.map((keys) => ({ fields: [[...keysOf(path), ...keys]] })));
  }
}

function parentAt(doc: Json, keys: Keys, path: string): Json {
  return keys.reduce(
    (n, k) => (k === '*' ? (n.items ?? n.additionalProperties) : n.properties?.[k]) ?? missing(path),
    doc,
  );
}

function renamed(name: string): EditAt {
  return (parent, was) => {
    parent.properties = rekey(parent.properties, was, name);
    parent.required = (parent.required ?? []).map((k: string) => (k === was ? name : k));
  };
}

function takenOut(path: string, moved: { node: Json; required: boolean }): EditAt {
  return (parent, was) => {
    moved.node = parent.properties?.[was] ?? missing(path);
    moved.required = (parent.required ?? []).includes(was);
    delete parent.properties[was];
    parent.required = (parent.required ?? []).filter((k: string) => k !== was);
  };
}

function putIn(name: string, moved: { node: Json; required: boolean }): EditAt {
  return (parent) => {
    parent.properties = { ...parent.properties, [name]: moved.node };
    if (moved.required) {
      parent.required = [...(parent.required ?? []), name];
    }
  };
}

function missing(path: string): never {
  throw new Error(`schema edit: no such field ${path}`);
}

function rekey(props: Json, from: string, to: string): Json {
  if (!(from in props)) {
    missing(from);
  }
  return Object.fromEntries(Object.entries(props).map(([k, v]) => [k === from ? to : k, v]));
}

function putField(parent: Json, name: string, f: Any, id?: string): void {
  const node = structuredClone(f.node);
  parent.properties[name] = id ? { ...node, 'x-id': id } : node;
  parent.required = requiredWith(parent.required ?? [], name, f.opt);
}

// A required field keeps its place in `required`.
function requiredWith(listed: string[], name: string, optional: boolean): string[] {
  const others = listed.filter((k) => k !== name);
  if (optional) {
    return others;
  }
  if (listed.includes(name)) {
    return listed;
  }
  return [...others, name];
}

export function edit(read: SchemaInfo, fn: (e: Editor) => Editor): Named {
  return { name: read.name, schema: fn(new Editor(read.schema as Json)).schema, expect: read.version };
}
