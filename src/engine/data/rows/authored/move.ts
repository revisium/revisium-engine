import { randomUUID } from 'node:crypto';
import { EngineError, type Expect, type Written } from '../../../foundation/types/types.ts';
import type { Scope } from '../../../foundation/db/index.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import { moveRow } from '../../../versioning/versions/index.ts';
import type { Uses } from '../types.ts';
import { byIds, expect } from './expect.ts';
import { draftWrite } from './transaction.ts';
import { one, written } from './written.ts';

// Row `id` of table `name`; `to`: its new id (a rename, a copy), null: removed.
export type Move = { branch: string; name: string; id: string; to: string | null };

// A rename writes the row only: references hold its identity.
export function moveIn(engine: Uses, s: Scope, { branch, name, id, to }: Move, o: Expect = {}): Promise<Written> {
  const { expect: version } = o;
  const op = to === null ? 'remove' : 'rename';
  const change = async (ctx: Ctx) => {
    const t = await engine.schemas.table(ctx.q, ctx.p, name);
    await expect(engine, ctx, t, [{ id, expect: version }]);
    const moved = () => moveRow(ctx.q, ctx.p, { tbl: t.uid, id }, to);
    const uid = await engine.path.around(ctx, { kind: 'row', table: name, id, to }, moved);

    return one(await written(engine, ctx, [{ t, rows: [{ id: to ?? id, uid }] }]));
  };

  return draftWrite(engine, version !== undefined)(s, branch, op, change);
}

// A new row (own identity, history, times) with the stored data of `id` (its expected version: the source's): links and
// references as they are, files shared (`restore`).
export function copyRow(engine: Uses, s: Scope, { branch, name, id, to }: Move & { to: string }, o: Expect = {}) {
  const { expect: version } = o;

  return engine.inDraftExclusively(s, branch, 'copy', async (ctx) => {
    const t = await engine.schemas.table(ctx.q, ctx.p, name);
    await expect(engine, ctx, t, [{ id, expect: version }]);
    const [src] = await byIds(ctx, t, [id]);
    const taken = (await ctx.store.byId(t.uid, [to])).length > 0;
    if (taken) {
      throw new EngineError('exists', `row exists: ${to}`, [{ table: name, id: to }]);
    }
    const copy = { uid: randomUUID(), id: to, data: src.data };
    await engine.path.write(ctx, [{ name, rows: [copy] }], { event: { restore: true } });

    return one(await written(engine, ctx, [{ t, rows: [copy] }]));
  });
}
