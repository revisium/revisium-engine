import { isDeepStrictEqual as same } from 'node:util';
import { EngineError } from '../../../foundation/types/index.ts';
import { patch } from '../../../foundation/row-data/index.ts';
import { holds } from './pointers.ts';
import type { Planned } from './types.ts';

// A planned patch on a stored row: it applies to the row as stored, so a link the patch does not touch keeps its row; an
// operation that fails refuses it (invalid_data, naming the row). A change of the field that names the table of field
// references is refused while the row holds one (their stored addresses would not follow).
export function applyPatch<R extends { id: string; data: unknown }>(p: Planned, r: R): R {
  const data = patch(r.data, p.patch, `patch of ${p.table}/${r.id}`, [{ table: p.table, id: r.id }]);
  const retargets = ([of, k]: [string, string[]]) => !same((r.data as any)?.[of], data?.[of]) && holds(data, k);
  if (p.fields.some(retargets)) {
    throw new EngineError(
      'unsupported',
      `patch of ${p.table}/${r.id}: it changes the table its field references name; put the row whole`,
      [{ table: p.table, id: r.id }],
    );
  }

  return { ...r, data };
}
