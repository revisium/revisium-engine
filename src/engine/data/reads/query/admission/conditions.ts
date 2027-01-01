import { parseJsonPath } from '@revisium/prisma-pg-json';
import { format } from '../../../../foundation/schema-model/index.ts';
import { TIMES, timeKey } from '../../../../versioning/field-sql/index.ts';

export type Cond = Record<string, any> & { path: string };

// Each range operator and the bound it implies on the index key: non-strict, as the key is lossy.
export const BOUND: Record<string, string> = { gt: '>=', gte: '>=', lt: '<=', lte: '<=' };

export const TIME_KEYS = TIMES.map(timeKey);

export const ops = (c: object) => Object.keys(c).filter((k) => k !== 'path');

export const dataPath = (d: { path: string | string[] }) => format(parseJsonPath(d.path));

export const isEq = (c: Cond) =>
  !c.path.includes('[]') && ops(c).join() === 'equals' && ['string', 'number', 'boolean'].includes(typeof c.equals);

export const isRange = (c: Cond) => !c.path.includes('[]') && ops(c).every((o) => o in BOUND);

export const idServed = (c: any) =>
  ops(c).every((o) => ['equals', 'in', 'startsWith', ...Object.keys(BOUND)].includes(o));

// The conditions of a `where` that is an AND of field conditions (`data`, `id`, the times); null for anything else
// (OR, NOT, …, a data path spelt as a time's key).
export function flat(w: any): any[] | null {
  if (!w) {
    return [];
  }
  const parts = [w.AND ?? []].flat().map(flat);
  const own = ownConditions(w);
  const other = Object.keys(w).some((k) => !['AND', 'data', 'id', ...TIMES].includes(k)) || parts.includes(null);
  if (other || spelledAsTime(w)) {
    return null;
  }

  return [...own, ...parts.flat()];
}

function ownConditions(w: any): any[] {
  const own: any[] = [];
  if (w.data) {
    own.push({ ...w.data, path: dataPath(w.data) });
  }
  own.push(...TIMES.filter((t) => w[t]).map((t) => ({ ...w[t], path: timeKey(t).path })));
  if (w.id) {
    own.push({ id: w.id });
  }

  return own;
}

const spelledAsTime = (w: any) => w.data && TIME_KEYS.some((k) => k.path === dataPath(w.data));
