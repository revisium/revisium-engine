// A page of a paged read (contract/types.ts `Paging`, `Page`): the read asks for one item more than the page holds; when it
// came, `next` is the cursor of the last item kept.
import type { Page } from '../contract/types.ts';

export const LIMIT = 100; // the default page size

type Cursor<T> = (last: T) => string;

export const pageOf = <T>(rows: T[], limit: number, cursor: Cursor<T>): Page<T> =>
  rows.length > limit ? { items: rows.slice(0, limit), next: cursor(rows[limit - 1]) } : { items: rows };

// A page of `limit` items (else LIMIT): `read` takes how many items to read, one more than the page holds.
export async function readPage<T>(limit: number | undefined, read: (n: number) => Promise<T[]>, cursor: Cursor<T>) {
  const size = limit ?? LIMIT;
  return pageOf(await read(size + 1), size, cursor);
}
