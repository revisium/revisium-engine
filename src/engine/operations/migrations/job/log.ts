import type { LogEntry, LogOp } from '../../../foundation/types/types.ts';
import type { Point, Q } from '../../../foundation/db/index.ts';
import { writeCatalog } from '../../../data/tables/catalog.ts';
import { catalogRowWithLog } from '../../../versioning/versions/index.ts';

type Logged = { name: string; schema: object };

// A save that runs no job logs its step here too.
export async function logStep(q: Q, p: Point, target: Logged, entry: LogEntry): Promise<void> {
  const r = await catalogRowWithLog(q, p, target.name);
  const step = { ...entry, ops: entry.ops.map(withoutTargetName) };
  await writeCatalog(q, p, [{ id: target.name, data: { schema: target.schema, log: [...(r?.data.log ?? []), step] } }]);
}

function withoutTargetName({ table: _, definition: __, ...o }: LogOp & { table?: string; definition?: string }): LogOp {
  return o as LogOp;
}
