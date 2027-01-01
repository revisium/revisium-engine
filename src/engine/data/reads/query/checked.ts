import { parseJsonPath } from '@revisium/prisma-pg-json';
import type { Query } from '../../../foundation/types/index.ts';
import { plain } from '../../../foundation/row-data/index.ts';
import { DIRECTIONS, LOGIC, ROW_FIELDS, directionOf } from './language.ts';
import { asUnsupported } from './unsupported.ts';

// Checked before any SQL is built: the library writes field names and a sort's direction into a statement as text.
export const checked = <T extends object>(qy: T, fields = ROW_FIELDS): T =>
  asUnsupported(() => {
    const { where, orderBy = [] } = qy as Query;
    filterChecked(where, fields);
    for (const o of [orderBy].flat()) {
      orderChecked(o, fields);
    }

    return qy;
  });

function filterChecked(w: unknown, fields: string[]): void {
  if (Array.isArray(w)) {
    w.forEach((x) => filterChecked(x, fields));
    return;
  }
  if (!plain(w)) {
    return;
  }
  for (const [k, x] of Object.entries(w)) {
    if (LOGIC.includes(k)) {
      filterChecked(x, fields);
    } else {
      fieldChecked(k, x, fields);
    }
  }
}

function orderChecked(o: object, fields: string[]) {
  for (const [k, x] of Object.entries(o)) {
    fieldChecked(k, x, fields);
    const direction = directionOf(x);
    if (!DIRECTIONS.includes(direction)) {
      throw new Error(`a sort direction is asc or desc, not ${direction}`);
    }
  }
}

function fieldChecked(k: string, x: unknown, fields: string[]) {
  if (!fields.includes(k)) {
    throw new Error(`no such field: ${k}`);
  }
  const textPath = plain(x) && x.path && !Array.isArray(x.path);
  if (textPath) {
    parseJsonPath(x.path);
  }
}
