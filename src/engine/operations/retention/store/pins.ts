import sql from 'sql-template-tag';
import type { Q } from '../../../foundation/db/index.ts';

// A pinned revision is never squashed.
export const pinRev = (q: Q, rev: string, label: string | null) =>
  q.query(sql`update rev set pin = ${label} where seq = ${rev}`);

export const unpinRev = (q: Q, rev: string) => pinRev(q, rev, null);
