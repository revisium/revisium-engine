import type { PathStep, ScalarKind, ValueType } from '@revisium/formula';
import type { Path } from '../../../../engine/foundation/types/index.ts';
import { SYS, type Node } from '../../../contract.ts';
import { pathOf } from '../model/places.ts';
import { tableOf, type World } from '../model/tables-at-point.ts';

// The mark of a type whose data is outside the row: a link to a row of `to`, or the rows of `back` whose link `link` is it.
export type Mark = { to: string } | { back: string; link: string; sort?: string };

type NodeSchema = Node['schema'];

// A field of a table: its keys from the row.
type At = { table: string; keys: Path };

// `other`: in a row reached outside of the formula's own (its system field `id` is filled); `hops`: its links lead on
// (not in referrers: the base's read edges have no hop after a backlink).
export type Seen = { other: boolean; hops: boolean };

const UNSUPPORTED: ValueType = { kind: 'unsupported', nullable: false };
const ID_TYPE: ValueType = { kind: 'text', nullable: false };
const KINDS: Record<string, ScalarKind> = { string: 'text', number: 'number', integer: 'integer', boolean: 'boolean' };

// The type of a schema node for a formula.
export function typeAt(w: World, s: NodeSchema, at: At, seen: Seen): ValueType {
  const to = w.link(at.table, pathOf(at.keys));
  if (to !== undefined) {
    return linkType(w, to, typesOf(s).includes('null'), seen);
  }
  if (s && SYS in s) {
    return seen.other && s[SYS] === 'id' ? ID_TYPE : UNSUPPORTED;
  }

  return valueType(w, s, at, seen);
}

export function rowType(w: World, table: string, seen: Seen): ValueType {
  return typeAt(w, tableOf(w, table).schema, { table, keys: [] }, seen);
}

function typesOf(s: NodeSchema): string[] {
  return [s?.type].flat();
}

// A link reads as the row it holds; a pair cannot be read.
function linkType(w: World, to: string | null, nullable: boolean, seen: Seen): ValueType {
  if (to === null || !seen.hops) {
    return UNSUPPORTED;
  }

  return { ...rowType(w, to, { other: true, hops: true }), nullable, outside: { to } satisfies Mark };
}

function valueType(w: World, s: NodeSchema, at: At, seen: Seen): ValueType {
  const types = typesOf(s);
  const nullable = types.includes('null');
  const kind = types.map((t) => KINDS[t]).find(Boolean);
  if (kind) {
    return { kind, nullable };
  }
  if (types.includes('object')) {
    return { kind: 'object', nullable, field: (name) => propertyType(w, s, { ...at, keys: [...at.keys, name] }, seen) };
  }
  if (types.includes('array')) {
    return { kind: 'list', nullable, item: () => typeAt(w, s.items, { ...at, keys: [...at.keys, '*'] }, seen) };
  }

  return UNSUPPORTED;
}

function propertyType(w: World, s: NodeSchema, at: At, seen: Seen): ValueType | undefined {
  const name = at.keys.at(-1)!;
  if (!s.properties || !Object.hasOwn(s.properties, name)) {
    return undefined;
  }

  return typeAt(w, s.properties[name], at, seen);
}

// `@referrers(from.link)`: rows of table `from` whose top-level link `link` holds a row of `table`.
export function referrersOf(w: World, table: string) {
  return (from: string, path: readonly PathStep[], sort?: string): ValueType | undefined => {
    const [step, ...rest] = path;
    const isLinkHere = step?.kind === 'field' && !rest.length && w.link(from, step.name) === table;
    if (!isLinkHere) {
      return undefined;
    }
    const mark: Mark = { back: from, link: step.name, sort };

    return { kind: 'list', nullable: false, item: () => rowType(w, from, { other: true, hops: false }), outside: mark };
  };
}
