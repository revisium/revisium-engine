import { isDeepStrictEqual as same } from 'node:util';
import { EngineError, type MergeOptions } from '../../../foundation/types/types.ts';
import type { Ctx } from '../../../runtime/plugin-host/index.ts';
import { CATALOG, taken, uidsById } from '../../../versioning/versions/index.ts';
import type { Changed, Write } from '../plan/planning.ts';
import type { Table, Writing } from './writing.ts';

// An id another row holds here and does not leave in this merge (both sides created a row or table with one name,
// independently): a conflict, before any write.
export async function refuseHeldIds(ctx: Ctx, writes: Write[]): Promise<void> {
  const puts = writes.filter((w) => w.to);
  const held = await uidsById(
    ctx.q,
    ctx.p,
    puts.map((w) => w.tbl),
    puts.map((w) => w.to!.id),
  );
  const heldByAnother = (w: Write) => {
    const holder = held.get(`${w.tbl}/${w.to!.id}`);
    return holder && holder !== w.uid && !writes.some((x) => x.uid === holder && x.to?.id !== w.to!.id);
  };
  const clash = puts.filter(heldByAnother);
  if (clash.length) {
    throw new EngineError(
      'merge_conflict',
      `id held by another row: ${clash.map((w) => w.to!.id).join(', ')}`,
      clash.map((w) => (w.tbl === CATALOG ? { table: w.to!.id } : { table: w.table, id: w.to!.id })),
    );
  }
}

// The tables whose schema the merge changes.
export const migratedTables = (writes: Write[]) =>
  writes.filter((w) => w.tbl === CATALOG && w.ours && w.to && !same(w.ours.data, w.to.data)).map((w) => w.uid);

// Rows the target added or changed since the base in a table whose schema the merge changes and that no replay brought
// along (the logs diverged): they must match it.
export function refuseUnfitRows(writes: Write[], mine: Changed[], schemas: Map<string, Table>): void {
  const migrated = migratedTables(writes);
  const unreplayed = (c: Changed) => migrated.includes(c.tbl) && c.to_id && !writes.some((w) => w.uid === c.uid);
  const old = (migrated.length ? mine : []).filter(unreplayed).filter((c) => !schemas.get(c.tbl)?.check(c.to_data));
  if (old.length) {
    throw new EngineError(
      'merge_conflict',
      `rows the merged schema refuses: ${old.map((c) => c.to_id).join(', ')}`,
      old.map((c) => ({ table: schemas.get(c.tbl)?.name ?? '', id: c.to_id! })),
    );
  }
}

// Every `after` against the merged state; a link to a row the selection leaves out: select it too.
export async function verifyEvents(m: Writing, opts: MergeOptions): Promise<void> {
  for (const e of m.events) {
    await m.engine.path.verify(m.ctx, [e]).catch((x) => {
      const leftOut = x.code === 'dangling_ref' && e.kind === 'rows' && opts.select;
      throw leftOut ? new EngineError('incomplete_selection', x.message, x.subjects) : x;
    });
  }
}

export async function refuseIdsHeldTwice(ctx: Ctx, writes: Write[], schemas: Map<string, Table>): Promise<void> {
  const dup = await taken(
    ctx.q,
    ctx.p,
    writes.map((w) => w.uid),
  );
  if (dup.length) {
    throw new EngineError(
      'merge_conflict',
      `id held by two rows: ${dup.map((d) => d.id).join(', ')}`,
      dup.map((d) => (d.tbl === CATALOG ? { table: d.id } : { table: schemas.get(d.tbl)?.name ?? '', id: d.id })),
    );
  }
}
