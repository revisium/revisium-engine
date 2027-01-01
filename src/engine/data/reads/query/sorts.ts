import { parseJsonPath } from '@revisium/prisma-pg-json';
import { EngineError } from '../../../foundation/types/index.ts';
import { TIMES, keyAt, timeKey, type Key } from '../../../versioning/field-sql/index.ts';
import { directionOf } from './language.ts';
import { asUnsupported } from './unsupported.ts';

export type KeyedSort = { key: Key; direction: string };

// A sort by a row's time or a plain data path orders by its index key; undefined: the library builds it.
export function keyedSort(schema: any, o: any): KeyedSort | undefined {
  const time = TIMES.find((t) => t in o);
  if (time) {
    return { key: timeKey(time), direction: directionOf(o[time]).toUpperCase() };
  }
  const aggregated = !!o.data?.aggregation;
  if (aggregated && !overArray(schema, o.data.path)) {
    throw new EngineError('unsupported', 'query: an aggregation reads an array');
  }
  const key = o.data && !aggregated ? keyAt(schema, o.data.path) : undefined;
  if (!key) {
    return undefined;
  }

  return { key, direction: (o.data.direction ?? 'asc').toUpperCase() };
}

// The path up to its first `[*]` (all of it without one) is an array in the schema.
function overArray(schema: any, path: string | string[]) {
  const keys = asUnsupported(() => parseJsonPath(path));
  const wildcard = keys.indexOf('*');
  const at = (wildcard < 0 ? keys : keys.slice(0, wildcard)).reduce(childSchema, schema);

  return at?.type === 'array';
}

const childSchema = (s: any, k: string) =>
  /^(-?\d+|last)$/.test(k) ? s?.items : (s?.properties?.[k] ?? s?.additionalProperties);
