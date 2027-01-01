import { type Plugin } from '../../contract.ts';
import { KEYWORD, REF, formulaKind } from './model/kind.ts';
import { checkPartial } from './partial/check.ts';
import { computed } from './rows/compute.ts';
import { checkSaved } from './saves/after.ts';
import { reads } from './compile/edges.ts';
import { followedSchema } from './saves/follow.ts';

export const formulas: Plugin = {
  keyword: KEYWORD,
  kinds: { [REF]: formulaKind },
  derived: true,
  checkPartial,
  async prepare(ctx, e) {
    if (e.kind === 'rows') {
      e.rows = await computed(ctx, e.table, e, e.rows);
    }
    if (e.kind === 'schema' && e.was && e.ops?.length) {
      e.schema = followedSchema(e.schema, e.nodes, e.was, e.ops);
    }
  },
  reads,
  after: checkSaved,
};
