import { COLUMN, get, map, plain, set, type Shown } from '../../contract.ts';
import type { Kind, SystemField } from './fields.ts';

export function stripSystemFields(data: unknown, sys: SystemField[]): unknown {
  return sys.reduce((d, f) => map(d, parentKeys(f), withoutKey(f.keys[f.projectedDepth - 1])), data);
}

export function showSystemFields<R extends Shown>(row: R, sys: SystemField[]): R {
  const data = sys.reduce((d, f) => (hasParent(d, f) ? set(d, f.keys, factOf(row, f.kind)) : d), row.data);
  return { ...row, data };
}

function parentKeys(f: SystemField): string[] {
  return f.keys.slice(0, f.projectedDepth - 1);
}

function hasParent(data: unknown, f: SystemField): boolean {
  return f.projectedDepth === 1 || plain(get(data, parentKeys(f)));
}

function withoutKey(key: string) {
  return (value: unknown) => {
    if (!plain(value)) {
      return value;
    }
    return Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));
  };
}

function factOf(row: Shown, kind: Kind): unknown {
  if (kind === 'version') {
    return row.version;
  }
  return (row as Record<string, unknown>)[COLUMN[kind]];
}
