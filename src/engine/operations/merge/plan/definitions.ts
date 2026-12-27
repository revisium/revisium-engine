import type { LogEntry, LogOp, Op } from '../../../foundation/types/types.ts';
import { placed, refPaths } from '../../../foundation/schema-model/definitions.ts';
import type { Refs } from '../../../foundation/schema-model/tree.ts';
import type { Stored } from '../../../foundation/db/index.ts';
import { EngineError } from '../../../foundation/types/types.ts';
import { kindOf } from '../../../data/tables/catalog.ts';
import { CATALOG } from '../../../versioning/versions/index.ts';
import { row, type Planning, type Steps } from './planning.ts';

type Definitions = { steps: [string, Steps][]; refs: Refs };

// A definition's steps reach the target's own use sites that no table entry of the source covers (a table or a field
// the target added): its ops placed there replay over every row of the table, and the entries are appended to its log.
export function placeDefinitions(pl: Planning): void {
  const defs = {
    steps: [...pl.steps].filter(([d]) => kindOf(pl.names.get(d)!) === 'def'),
    refs: pl.rules.refsFrom(pl.catalogs.ours),
  };
  for (const t of pl.catalogs.ours.filter((r) => kindOf(r.id) === 'table')) {
    placeOn(pl, t, defs);
  }
}

function placeOn(pl: Planning, t: Stored, defs: Definitions): void {
  const log: LogEntry[] = pl.writes.find((w) => w.uid === t.uid)?.to?.data.log ?? t.data.log ?? [];
  const add = placedEntries(pl, t, defs, log);
  if (!add.length) {
    return;
  }

  if (pl.steps.has(t.uid)) {
    throw new EngineError(
      'unsupported',
      `${t.id}: the source changed it and the target uses a changed definition at a place of its own`,
      [{ table: t.id }],
    );
  }

  pl.steps.set(t.uid, { o: add, b: null });
  pl.placedOn.add(t.uid);
  pl.writes.push({
    tbl: CATALOG,
    uid: t.uid,
    table: t.id,
    ours: row(t.id, t.data),
    to: row(t.id, { ...t.data, log: [...log, ...add] }),
  });
}

// The entries of the definitions' steps the table's log lacks, their ops placed at each use site of the definition.
function placedEntries(pl: Planning, t: Stored, defs: Definitions, log: LogEntry[]): LogEntry[] {
  const at = (d: string) => refPaths(t.data.schema, defs.refs, pl.names.get(d)!);
  return defs.steps.flatMap(([d, s]) =>
    (s.o ?? [])
      .filter((e) => at(d).length && !log.some((x) => x.g === e.g))
      .map((e) => ({ g: e.g, ops: at(d).flatMap((p) => e.ops.map((o) => placed(o as Op, p) as LogOp)) })),
  );
}
