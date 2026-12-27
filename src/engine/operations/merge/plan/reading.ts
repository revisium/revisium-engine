import type { MergeOptions, Select } from '../../../foundation/types/types.ts';
import { EngineError } from '../../../foundation/types/types.ts';
import type { Point, Q, Stored } from '../../../foundation/db/index.ts';
import { version } from '../../../foundation/schema-model/definitions.ts';
import { BUILTIN, catalog } from '../../../data/tables/catalog.ts';
import { changedRows, rowsAt } from '../../../versioning/versions/index.ts';
import { items } from '../../partial/index.ts';
import { baseRev } from '../store/history.ts';
import { sourceHistory } from './history.ts';
import { targetChanged, type Changed, type Planning, type Rules, type Sides } from './planning.ts';

// What a plan reads first: the base, the three catalogs, the source's changes since the base with the target's rows,
// the selections resolved, the source's recorded history and the target's own changes.
export async function startPlanning(q: Q, sides: Sides, opts: MergeOptions, rules: Rules): Promise<Planning> {
  const base = await baseRev(q, sides.ours, sides.theirs);
  const catalogs = await readCatalogs(q, base, sides);
  const all = [catalogs.base, catalogs.theirs, catalogs.ours].flat();
  const changes = await changedRows(q, base, sides.theirs);
  const now = await rowsAt(
    q,
    sides.ours,
    changes.map((c) => c.uid),
  );
  const resolved = resolver(all, changes, now);
  const select = opts.select && resolved(opts.select);
  const resolve = resolved(opts.resolve ?? []);
  const history = await sourceHistory(
    q,
    sides,
    changes.filter((c) => targetChanged({ now }, c)).map((c) => c.uid),
  );
  const mine = await changedRows(q, base, sides.ours);
  const names = new Map(all.map((t) => [t.uid, t.id]));
  return {
    q,
    ours: sides.ours,
    catalog: catalogs.ours,
    allowLoss: !!opts.allowLoss,
    rules,
    names,
    changes,
    now,
    select,
    resolve,
    history,
    mine,
    ...found(),
  };
}

const found = () => ({
  conflicts: [],
  writes: [],
  failed: [],
  lost: [],
  skipped: [],
  steps: new Map(),
  replayed: new Map(),
  placedOn: new Set<string>(),
});

// The catalogs of the base, the source and the target; the built-ins of both sides at one version.
async function readCatalogs(q: Q, base: Point, sides: Sides) {
  const catalogs = {
    base: (await catalog(q, base, true)).content,
    theirs: (await catalog(q, sides.theirs, true)).content,
    ours: (await catalog(q, sides.ours, true)).content,
  };
  refuseOtherBuiltins(catalogs.ours, catalogs.theirs);
  return catalogs;
}

// The built-ins of both sides at one version, else upgrade_required.
function refuseOtherBuiltins(ours: Stored[], theirs: Stored[]): void {
  const odd = ours.filter(
    (r) =>
      r.id.startsWith(BUILTIN) && version(r.data.schema) !== version(theirs.find((x) => x.id === r.id)?.data.schema),
  );
  if (odd.length) {
    throw new EngineError(
      'upgrade_required',
      `built-in versions differ: ${odd.map((r) => r.id).join(', ')}; upgrade the older side first`,
      odd.map((r) => ({ table: r.id })),
    );
  }
}

// A table by name (or uid) on any side; a row by its base, source or target id. Not found: left out.
function resolver(all: Stored[], changes: Changed[], now: Planning['now']) {
  const byName = new Map<string, string>();
  for (const t of all) {
    byName.set(t.id, t.uid).set(t.uid, t.id);
  }

  const row = (t: string, id: string) =>
    changes.find((c) => c.tbl === t && [c.from_id, c.to_id, now.get(c.uid)?.id].includes(id))?.uid;
  return <S extends Select>(sel: S[]) => items(sel, { table: (n) => byName.get(n), row }, false);
}
