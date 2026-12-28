import { lockBranchKeys, lockRowKeys } from '../../../foundation/db/index.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';

export const BULK = 500; // a change locking more keys than this takes one branch-wide lock instead

// Advisory locks for this transaction: the branch (shared, or exclusive for more than BULK keys), then each key in hash
// order, so writers never wait on each other in a cycle. A job locks nothing: it writes only its own generation.
export async function lock(ctx: Ctx, keys: string[] | null, exclusive = false) {
  if (ctx.job) {
    return;
  }
  const bulk = !keys || keys.length > BULK;
  await lockBranchKeys(ctx.q, ctx.p.branch, bulk);
  const eachKey = !bulk && keys!.length > 0;
  if (eachKey) {
    await lockRowKeys(ctx.q, ctx.p.branch, keys!, exclusive);
  }
}
