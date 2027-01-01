import type { Paging } from '../../foundation/types/index.ts';
import { FOREVER } from '../versions/index.ts';

export function revisionBefore(o: Paging): string {
  return o.after && /^\d+$/.test(o.after) ? o.after : FOREVER;
}
