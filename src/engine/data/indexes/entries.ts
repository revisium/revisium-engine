import { EngineError, type ErrorCode, type Path } from '../../foundation/types/types.ts';
import { INDEXES, format, nodes as nodesOf, typesOf, type Node } from '../../foundation/schema-model/tree.ts';
import { columnOf } from '../../foundation/schema-model/stored.ts';
import { isTime, timeKey, type Key, type KeyType } from '../../versioning/keys/index.ts';
import type { Edges } from '../refs/index.ts';

/**
 * One physical index of a table: an ordered B-tree over its keys, a GIN set index over one path through arrays, or a
 * GIN full-text index. `mode: 'values'` marks the search entry of `x-indexes`; `ensureIndex` searches every value.
 */
export type Spec = {
  kind: 'ordered' | 'set' | 'search';
  fields: Key[];
  mode?: 'values';
};

type FieldsEntry = { fields: (Path | string)[]; kind?: undefined };
export type Entry = FieldsEntry | { kind: 'search'; fields?: undefined };

export const SEARCH: Spec = { kind: 'search', fields: [], mode: 'values' };

// With the row id, the whole key of an ordered entry stays under the B-tree entry limit.
export const MAX_FIELDS = 3;

const LIST_PATH = /^\w+(\.(\w+|\*))*$/;

export function refuseEntry(why: string, entry?: unknown, code: ErrorCode = 'unsupported'): never {
  const named = entry === undefined ? '' : ` ${JSON.stringify(entry)}`;
  throw new EngineError(code, `x-indexes: ${why}${named}`);
}

export function entriesOf(schema: object): Entry[] {
  return (schema as Record<string, Entry[] | undefined>)[INDEXES] ?? [];
}

export function specsOfTable(edges: Edges, schema: object): Spec[] {
  const nodes = nodesOf(schema);
  const references = edges.edgesOf(nodes).map((edge): Spec => ({
    kind: edge.path.includes('[]') ? 'set' : 'ordered',
    fields: [{ path: edge.path, type: 'text' }],
  }));
  return [...references, ...specsOf(nodes, entriesOf(schema))];
}

export function specsOf(nodes: Node[], entries: Entry[]): Spec[] {
  return entries.map((entry) => specOf(nodes, entry));
}

function specOf(nodes: Node[], entry: Entry): Spec {
  if (isSearchEntry(entry)) {
    return SEARCH;
  }
  checkShape(entry);
  const fields = entry.fields.map((field) => fieldKey(nodes, field, entry));
  const set = fields.some((field) => field.path.includes('[]'));
  checkFields(fields, set, entry);
  return { kind: set ? 'set' : 'ordered', fields };
}

function isSearchEntry(entry: Entry): boolean {
  return entry?.kind === 'search' && Object.keys(entry).length === 1;
}

function checkShape(entry: unknown): asserts entry is FieldsEntry {
  const fields = (entry as FieldsEntry | null)?.fields;
  const onlyFields = typeof entry === 'object' && entry !== null && Object.keys(entry).every((k) => k === 'fields');
  if (!onlyFields || !Array.isArray(fields) || fields.length === 0) {
    refuseEntry('an entry has a list of `fields` only', entry);
  }
}

function checkFields(fields: Key[], set: boolean, entry: FieldsEntry): void {
  if (new Set(fields.map((field) => field.path)).size < fields.length) {
    refuseEntry('a field twice', entry);
  }
  if ((set && fields.length > 1) || fields.length > MAX_FIELDS) {
    refuseEntry(`a path through an array is alone in its entry; at most ${MAX_FIELDS} fields`, entry);
  }
}

function fieldKey(nodes: Node[], field: Path | string, entry: Entry): Key {
  if (isTime(field)) {
    return timeKey(field);
  }
  return dataKey(nodes, listPath(field, entry), entry);
}

export function listPath(field: unknown, entry?: Entry): Path {
  if (Array.isArray(field) && isListPath(field)) {
    return field;
  }
  return refuseEntry('a path is a list of names (letters, digits, _) and "*"', entry ?? field);
}

function isListPath(field: unknown[]): field is Path {
  const names = field.every((name) => typeof name === 'string' && !name.includes('.'));
  return names && LIST_PATH.test(field.join('.'));
}

function dataKey(nodes: Node[], path: Path, entry: Entry): Key {
  const node = nodes.find((n) => n.path?.join() === path.join()) ?? refuseEntry('no such field', entry, 'dangling_ref');
  const column = columnOf(node.schema);
  const key: Key = { path: format(path), type: keyTypeOf(node, entry) };
  if (column) {
    key.column = column;
  }
  return key;
}

function keyTypeOf(node: Node, entry: Entry): KeyType {
  if (insideDictionary(node)) {
    refuseEntry('a dictionary value', entry);
  }
  const types = new Set(typesOf(node.schema));
  const type = types.size === 1 ? [...types][0] : undefined;
  if (type === 'number' || type === 'integer') {
    return 'number';
  }
  if (type === 'string' || type === 'boolean') {
    return 'text';
  }
  return refuseEntry('not a scalar of one type', entry);
}

function insideDictionary(node: Node): boolean {
  for (let at: Node | undefined = node; at; at = at.parent) {
    if (at.via === 'additionalProperties') {
      return true;
    }
  }
  return false;
}
