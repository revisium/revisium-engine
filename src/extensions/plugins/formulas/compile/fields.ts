import type { Path } from '../../../../engine/foundation/types/index.ts';
import { EMPTY, type Field } from '../../../contract.ts';
import { bad, unsupported } from '../model/errors.ts';

export type Formula = { keys: Path; fallback: unknown; nullable: boolean };

// Constraints on a value that may hold a formula field: its fallback could break them.
const HOLDS = ['enum', 'const', 'uniqueItems'];

// A formula field's refusals of its place and fallback (its default, or null, or the empty value of its type).
export function formulaOf(schema: object, f: Field): Formula & { text: string } {
  refusePlace(schema, f);
  const s = f.schema as any;
  const kinds: string[] = [s.type].flat();
  const nullable = kinds.includes('null');
  const fallback = fallbackOf(s, kinds, nullable);
  if (!fits(fallback, kinds, nullable)) {
    throw bad(`the default of formula ${f.path} is not of its type`);
  }

  return { keys: f.keys, text: String((f.value as { expression?: unknown })?.expression), fallback, nullable };
}

function refusePlace(schema: object, f: Field) {
  if (f.keys.at(-1) === '*') {
    throw unsupported(`a formula field is a property of an object, not an array item: ${f.path}`);
  }
  const holds = (i: number) => HOLDS.some((k) => k in (schemaAt(schema, f.keys.slice(0, i)) ?? {}));
  if (f.keys.some((_, i) => holds(i))) {
    throw unsupported(`${HOLDS.join(', ')} on a value holding a formula field: ${f.path}`);
  }
}

function fallbackOf(s: any, kinds: string[], nullable: boolean): unknown {
  if ('default' in s) {
    return s.default;
  }
  if (nullable) {
    return null;
  }

  return EMPTY[kinds[0]];
}

function fits(fallback: unknown, kinds: string[], nullable: boolean): boolean {
  if (fallback === null) {
    return nullable;
  }

  return kinds.some((k) => k === typeof fallback || (k === 'integer' && Number.isInteger(fallback)));
}

function schemaAt(schema: any, keys: Path) {
  return keys.reduce((s, k) => (k === '*' ? s?.items : s?.properties?.[k]), schema);
}
