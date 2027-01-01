import type { Path } from '../../foundation/types/index.ts';
import { EngineError } from '../../foundation/types/index.ts';
import { graft } from '../../foundation/row-data/index.ts';
import type { Put } from '../../foundation/db/index.ts';
import type { Change, Drafted, Rows, Run, Uses } from './request.ts';
import type { Taken } from './take-selection.ts';
import type { Writes } from './store/partial.ts';

// A row built from fields: `from`'s selected fields grafted onto the `to` row, prepared by its compiled table.
type Grafting = { to: Rows; from: Rows; paths: Map<string, Path[]>; drafted: Drafted };

type FieldRow = Writes['fields'][number];

// A commit builds the Head row with the Draft's fields; a revert the Draft row with Head's.
export async function rowsFromFields(engine: Uses, drafted: Drafted, run: Run, taken: Taken): Promise<FieldRow[]> {
  const [to, from] = run.commit ? [taken.prev, taken.now] : [taken.now, taken.prev];
  const out: FieldRow[] = [];
  for (const x of taken.fielded) {
    out.push({
      tbl: x.tbl,
      uid: x.uid,
      id: x.id!,
      ...(await rowFromFields(engine, run, x, { to, from, paths: taken.paths, drafted })),
    });
  }

  return out;
}

// Plugins `prepare` the row, then it must be valid (a union discriminator taken alone is not).
async function rowFromFields(engine: Uses, run: Run, x: Change, g: Grafting) {
  const table = run.names.get(x.tbl)!;
  const t = g.drafted.get(x.tbl)!;
  const data = g.paths.get(x.uid)!.reduce((d, p) => graft(d, g.from.get(x.uid)!.data, p), g.to.get(x.uid)!.data);
  const { e, valid } = await engine.path.prepareRows(
    engine.ctxOf(run.c, run.draft),
    { name: table, t, rows: [{ id: x.id!, uid: x.uid, data }] },
    { bad: [], event: { partial: true } },
  );
  if (!valid.length) {
    throw new EngineError(
      'incomplete_selection',
      `select also: the whole row ${table}/${x.id} (its fields alone make it invalid)`,
      [{ table, id: x.id! }],
    );
  }

  return { data: JSON.stringify(e.rows[0].data), note: JSON.stringify((e.rows[0] as Put).note ?? null) };
}
