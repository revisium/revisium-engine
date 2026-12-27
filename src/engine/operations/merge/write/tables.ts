import { writeCatalog, type Schemas } from '../../../data/tables/catalog.ts';
import type { Node } from '../../../foundation/schema-model/tree.ts';
import type { Write } from '../plan/planning.ts';
import { moveRows } from './moves.ts';
import { persistStep, type Table, type Writing } from './writing.ts';

// The catalog writes: renames and removals, then the puts (a changed schema of an existing table or definition is the
// Draft's one migration) and a schema event for each table put. Returns the tables of the Draft after them.
export async function writeTables(
  m: Writing,
  schemas: Schemas,
  cat: Write[],
  before: Map<string, Node[]>,
): Promise<Map<string, Table>> {
  await moveRows(m, cat, () => '');
  const puts = cat.filter((w) => w.to);
  await writeCatalog(
    m.ctx.q,
    m.ctx.p,
    puts.map((w) => ({ uid: w.uid, ...w.to! })),
  );
  const written = new Map((await schemas.tables(m.ctx.q, m.ctx.p)).map((t) => [t.uid, t]));
  for (const w of puts.filter((x) => written.has(x.uid))) {
    const t = written.get(w.uid)!;
    const e = { kind: 'schema' as const, table: w.to!.id, schema: t.schema, nodes: t.nodes, was: before.get(w.uid) };
    await persistStep(m, e, async () => {});
  }

  return written;
}
