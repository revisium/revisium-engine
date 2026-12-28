import { EngineError, type Batch } from '../../../foundation/types/types.ts';
import type { Scope } from '../../../foundation/db/index.ts';
import { rowsRefused } from '../../../foundation/kit/data.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import type { Compiled } from '../../tables/index.ts';
import { LIST, type Uses } from '../types.ts';
import { writeAuthored } from './authored.ts';
import { byIds, expect } from './expect.ts';
import { written } from './written.ts';

// Rows of several tables as one unit, in this order: the size, every expect, a missing table, a row given twice, a
// removed row missing; then the puts through writeAuthored (they may link each other), then the removals staged and
// verified together (`replace`).
export const batch = (engine: Uses, s: Scope, branch: string, changes: Batch) =>
  engine.inDraftExclusively(s, branch, 'batch', async (ctx) => {
    const given = rowsGiven(changes);
    if (given.length > LIST) {
      throw new EngineError('too_large', `more than ${LIST} rows in one batch: import is for that`);
    }
    await expectAll(engine, ctx, changes);
    const ts = await tablesOf(engine, ctx, changes);
    refuseGivenTwice(given);
    await removedRows(ctx, ts, changes); // existence before validity
    const puts = await writeAuthored(engine, ctx, putsOf(changes));
    const gone = (await removedRows(ctx, ts, changes)).map((was, i) => ({ name: changes[i].table, was, out: [] }));
    await engine.path.replace(ctx, gone);

    return written(engine, ctx, puts, true);
  });

const rowsGiven = (changes: Batch) =>
  changes.flatMap((x) =>
    [...(x.put ?? []), ...(x.remove ?? [])].map((r) => JSON.stringify({ table: x.table, id: r.id })),
  );

// Versions before existence: every expect of the tables there are, then a missing table.
async function expectAll(engine: Uses, ctx: Ctx, changes: Batch) {
  for (const x of changes) {
    const t = await engine.schemas.table(ctx.q, ctx.p, x.table).catch(() => undefined);
    if (t) {
      await expect(engine, ctx, t, [...(x.put ?? []), ...(x.remove ?? [])]);
    }
  }
}

async function tablesOf(engine: Uses, ctx: Ctx, changes: Batch) {
  const ts: Compiled[] = [];
  for (const x of changes) {
    ts.push(await engine.schemas.table(ctx.q, ctx.p, x.table));
  }

  return ts;
}

const putsOf = (changes: Batch) =>
  changes.map((x) => ({ table: x.table, rows: (x.put ?? []).map((r) => ({ id: r.id, data: r.data })) }));

// The first row given a second time, a put and a removal alike.
function refuseGivenTwice(given: string[]) {
  const seen = new Set<string>();
  const twice = given.find((k) => seen.size === seen.add(k).size);
  if (twice) {
    throw rowsRefused('exists', 'a row is given twice in one batch', [JSON.parse(twice)]);
  }
}

// The removed rows of each table, as stored now.
async function removedRows(ctx: Ctx, ts: Compiled[], changes: Batch) {
  const rows = [];
  for (const [i, x] of changes.entries()) {
    rows.push(
      await byIds(
        ctx,
        ts[i],
        (x.remove ?? []).map((r) => r.id),
      ),
    );
  }

  return rows;
}
