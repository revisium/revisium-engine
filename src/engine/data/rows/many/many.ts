import type { Expect, Operation, RowSet, SchemaPatch, Wait, Written } from '../../../foundation/types/types.ts';
import type { Scope } from '../../../foundation/db/index.ts';
import type { Guarded } from '../../../runtime/draft-guard/index.ts';
import type { Ctx, Found } from '../../../runtime/plugin-host/index.ts';
import { pending } from '../../../versioning/calls/index.ts';
import { versionsOf } from '../../reads/index.ts';
import type { Compiled } from '../../tables/index.ts';
import { changeRow } from '../bulk/kind.ts';
import { BULK } from '../path/lock.ts';
import { plan } from '../patch/plan.ts';
import type { Uses } from '../types.ts';
import { selectByFilter, selectByIds } from './select.ts';

// What `many` does to each row: a JSON Patch (planned once), or the row removed.
export type How = { patch: SchemaPatch[] } | { remove: true };

export type ManyRows = { branch: string; op: Guarded; name: string; rows: RowSet; how: How };

// patch, patchMany, removeMany: the rows selected, then the change planned, under the exclusive lock (versions, then
// existence, then validity); up to BULK rows changed at once through the bulk kind's change and `replace`, more by a
// bulk job (an id list resolved to uids; a filter a big table would refuse goes there unprobed). patch returns the
// row's version; patchMany and removeMany an operation, its result the rows written (changed or removed).
export async function many(
  engine: Uses,
  s: Scope,
  change: ManyRows,
  o: Wait & Expect = {},
): Promise<Operation | Written> {
  const { expect, wait } = o;
  const out = await engine.inDraftExclusively(s, change.branch, change.op, (ctx) =>
    changeInDraft(engine, ctx, change, expect),
  );
  if (typeof out === 'string') {
    return engine.work.operation(s, out, { wait });
  }

  return out;
}

async function changeInDraft(engine: Uses, ctx: Ctx, { op, name, rows, how }: ManyRows, expect?: string) {
  const t = await engine.schemas.table(ctx.q, ctx.p, name);
  const { found, select } =
    'ids' in rows
      ? await selectByIds(engine, ctx, t, { ids: rows.ids, expect })
      : await selectByFilter(engine, ctx, t, rows);
  const args = { ...(await changeArgs(engine, ctx, t, how)), ...select };
  const changedNow = found !== null && found.length <= BULK;
  if (!changedNow) {
    return ctx.enqueue({ kind: op, tables: [t.uid], args });
  }
  const written = await engine.path.replace(ctx, [
    { name, was: found, out: found.map((r) => changeRow(args, r as any)) },
  ]);
  if (op !== 'patch') {
    return { done: true, result: { rows: written }, ...pending() };
  }

  return { version: await versionOf(engine, ctx, t, found), ...pending() };
}

// The job's arguments (also the inline change's): the planned patch, or the removal.
async function changeArgs(engine: Uses, ctx: Ctx, t: Compiled, how: How) {
  if ('patch' in how) {
    return plan(engine, ctx, t, how.patch);
  }

  return { table: t.name, remove: how.remove };
}

async function versionOf(engine: Uses, ctx: Ctx, t: Compiled, [row]: Found[]) {
  const [version] = await versionsOf(engine, ctx, t.nodes, [row.uid]);

  return version;
}
