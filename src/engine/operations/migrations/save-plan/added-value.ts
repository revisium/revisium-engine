import { EMPTY } from '../../../foundation/row-data/index.ts';
import { isRef, target, type Refs } from '../../../foundation/schema-model/index.ts';

// `doc`: the document a `$ref` in the node resolves in.
export function addedValue(s: any, refs: Refs, doc: object): unknown {
  if ('default' in s) {
    return s.default;
  }

  if (isRef(s)) {
    const found = target(s, doc, undefined, refs);
    return addedValue(found.schema, refs, found.doc);
  }

  if (s.oneOf) {
    return addedValue(s.oneOf[0], refs, doc);
  }

  return s.const ?? s.enum?.[0] ?? emptyOfType(s, refs, doc);
}

function emptyOfType(s: any, refs: Refs, doc: object): unknown {
  const type = [s.type].flat()[0];
  if (type === 'object') {
    const required: string[] = s.required ?? [];
    return Object.fromEntries(required.map((k) => [k, addedValue(s.properties?.[k] ?? {}, refs, doc)]));
  }

  return EMPTY[type] ?? null;
}
