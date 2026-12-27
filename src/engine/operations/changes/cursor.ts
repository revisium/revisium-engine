import type { Paging } from '../../foundation/types/types.ts';
import { FOREVER } from '../../versioning/versions/index.ts';

export function revisionBefore(o: Paging): string {
  return o.after && /^\d+$/.test(o.after) ? o.after : FOREVER;
}
