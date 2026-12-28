import type { Sql } from 'sql-template-tag';
import type { Ctx } from '../../runtime/plugin-host/index.ts';
import { REPAIRS } from './cap.ts';
import type { Edges } from './edges.ts';
import type { Write } from './hooks/types.ts';
import { linkedRefusal, tooManyRepairs } from './refusals.ts';
import { heldIn, writeRepaired } from './repaired.ts';

type Row = { table: string; id: string };

// Rows of table `name` removed at a job's generation (`gone`, a statement of their uids), checked and repaired as one
// removal: restrict refuses `in_use`, more rows to repair than the cap, `repaired` before included, `too_large`; else
// each referring row is written once, against all of them. Returns the rows repaired so far.
export async function refuseOrRepairRemoved(
  uses: { edges: Edges; write: Write },
  ctx: Ctx,
  removed: { name: string; gone: Sql },
  repaired: Row[],
): Promise<Row[]> {
  const es = await uses.edges.into(ctx, removed.name);
  if (!es.length) {
    return repaired;
  }
  const found = await ctx.store.removedReferrers(removed.gone, {
    repairing: es.filter((f) => f.on !== 'restrict'),
    restricting: es.filter((f) => f.on === 'restrict'),
    repaired,
    cap: REPAIRS,
  });
  const removal = { table: removed.name, id: found.first! };
  if (found.subjects.length) {
    throw linkedRefusal(removal, found.subjects);
  }
  if (found.rows > REPAIRS) {
    throw tooManyRepairs(removal, found.rows);
  }
  await writeRepaired(uses.write, ctx, found.holders, { es, holds: heldIn(found.held) });

  return withRepaired(repaired, found.holders);
}

const keyOf = (r: Row) => `${r.table}\0${r.id}`;

function withRepaired(repaired: Row[], holders: Row[]) {
  const known = new Set(repaired.map(keyOf));

  return [...repaired, ...holders.filter((h) => !known.has(keyOf(h)))];
}
