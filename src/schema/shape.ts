import type { Json, Keys } from './types.ts';
import type { Any, Shape } from './use.ts';

export function nodesOf(fields: Record<string, Any>): Json {
  return Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.node]));
}

export function objectNode(shape: Shape): Json {
  return {
    type: 'object',
    properties: nodesOf(shape),
    required: Object.keys(shape).filter((k) => !shape[k].opt),
    additionalProperties: false,
  };
}

export function indexedUnder(key: string, f: Any): Keys[] {
  return f.indexed.map((keys) => [key, ...keys]);
}

export function indexedIn(shape: Shape): Keys[] {
  return Object.entries(shape).flatMap(([k, f]) => indexedUnder(k, f));
}

// The text form of a path ('a', 'a.b', 'a[]', 'a[].b') as the keys the engine stores ('*': array items).
export function keysOf(path: string): Keys {
  return path.replaceAll('[]', '.*').split('.');
}
