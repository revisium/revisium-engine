import { parseJsonPath } from '@revisium/prisma-pg-json';
import { EngineError } from '../../foundation/types/types.ts';
import { typesOf } from '../../foundation/schema-model/tree.ts';
import { COLUMN, columnOf } from '../../foundation/schema-model/stored.ts';
import type { Key, KeyType } from './expressions.ts';

const NAME = /^\w+$/;
const POSITION = /^(\d+|last)$/;
const PLUGIN_PATH = /^\w+(\[\])*(\.\w+(\[\])*)*$/;

export const TIMES = ['createdAt', 'updatedAt'];

export function isTime(field: unknown): field is string {
  return typeof field === 'string' && TIMES.includes(field);
}

// The `#` keeps a time's key path apart from any data path, which is a list of names.
export function timeKey(name: string): Key {
  return { path: `#${name}`, type: 'text', column: COLUMN[name] };
}

export function keyAt(schema: unknown, path: string | string[]): Key | undefined {
  const names = plainNames(path);
  if (!names) {
    return undefined;
  }
  const field = schemaAt(schema, names);
  const key: Key = { path: names.join('.'), type: keyTypeOf(field) };
  const column = columnOf(field);
  if (column) {
    key.column = column;
  }
  return key;
}

export function valuePath(path: string): { array: boolean } {
  if (!PLUGIN_PATH.test(path)) {
    throw new EngineError('unsupported', `link path: ${path}`);
  }
  return { array: path.includes('[]') };
}

function plainNames(path: string | string[]): string[] | undefined {
  const names = path === '' ? [] : parseJsonPath(path);
  const plain = names.length > 0 && names.every((name) => NAME.test(name) && !POSITION.test(name));
  return plain ? names : undefined;
}

type SchemaNode = { properties?: Record<string, SchemaNode>; additionalProperties?: SchemaNode } | undefined;

function schemaAt(schema: unknown, names: string[]): SchemaNode {
  let at = schema as SchemaNode;
  for (const name of names) {
    at = at?.properties?.[name] ?? at?.additionalProperties;
  }
  return at;
}

// A dictionary value, a nullable number or a one-type union of numbers still sorts as a number.
function keyTypeOf(schema: unknown): KeyType {
  const types = new Set(typesOf(schema).map((type) => (type === 'integer' ? 'number' : type)));
  if (types.size === 1 && types.has('number')) {
    return 'number';
  }
  return 'text';
}
