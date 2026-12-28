import type { Page } from '../types/index.ts';

export const LIMIT = 100;

type Cursor<T> = (last: T) => string;

export function pageOf<T>(rows: T[], limit: number, cursor: Cursor<T>): Page<T> {
  if (rows.length > limit) {
    return { items: rows.slice(0, limit), next: cursor(rows[limit - 1]) };
  }
  return { items: rows };
}

// One row more than the page holds is read: when it comes, there is a next page.
export async function readPage<T>(limit: number | undefined, read: (n: number) => Promise<T[]>, cursor: Cursor<T>) {
  const size = limit ?? LIMIT;
  return pageOf(await read(size + 1), size, cursor);
}
