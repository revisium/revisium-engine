import type { Path } from '../../../../foundation/types/index.ts';

// ::numeric alone would also take spaces, NaN and Infinity.
export const NUMBER_TEXT = '^-?[0-9]+(\\.[0-9]+)?([eE][+-]?[0-9]{1,3})?$';

// A SQL string literal.
export const lit = (s: string) => `'${s.replaceAll("'", "''")}'`;

export const pathArray = (p: Path) => `array[${p.map(lit).join(', ')}]::text[]`;

export const json = (v: unknown) => `${lit(JSON.stringify(v))}::jsonb`;

export const at = (x: string, p: Path) => `(${x} #> ${pathArray(p)})`;

export const textAt = (x: string, p: Path) => `${x} #>> ${pathArray(p)}`;

export const isType = (x: string, p: Path, type: string) => `jsonb_typeof(${at(x, p)}) = '${type}'`;

// jsonb_set alone creates only the last key: a missing or null parent object is created here.
export function setAt(x: string, p: Path, v: string): string {
  if (!p.length) {
    return v;
  }

  if (p.length === 1) {
    return `jsonb_set(${x}, ${pathArray(p)}, ${v})`;
  }

  const parent = `coalesce(nullif(${x} -> ${lit(p[0])}, 'null'), '{}')`;
  return `jsonb_set(${x}, ${pathArray(p.slice(0, 1))}, ${setAt(parent, p.slice(1), v)})`;
}
