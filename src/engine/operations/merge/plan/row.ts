import { isDeepStrictEqual as same } from 'node:util';
import type { Select } from '../../../foundation/types/index.ts';
import { graft } from '../../../foundation/row-data/index.ts';
import { CATALOG } from '../../../versioning/versions/index.ts';
import { stepsAfter } from '../../changes/index.ts';
import type { Item } from '../../partial/index.ts';
import { ourRow, row, type Changed, type Planning, type V } from './state.ts';
import { mergeVersions, type Deciding } from './values.ts';
import { storedView, tookBefore, viewOf } from './derived-free.ts';

// The three versions of a changed row as merged (without derived values): the base's (b), the target's (o), the
// source's (t). `key`: the uid the selection names it by (a table: its own; a row: its table's).
type Versions = { cat: boolean; key: string; table: string; view: (v: V) => V; stored: V; o: V; b: V; t: V };

// One row of the source's changes into the plan: skipped, kept as the target holds it, or a write.
export function mergeChange(pl: Planning, c: Changed): void {
  const r = versionsOf(pl, c);
  const picked = pl.select?.filter((i) => itemNames(r, c, i));
  if (picked !== undefined && picked.length === 0) {
    skip(pl, c, r);
    return;
  }

  if (picked?.every((s) => s.path)) {
    r.t = fieldsPicked(r, picked);
  }

  if (bothAddedEqual(pl, c, r)) {
    return;
  }

  const to = mergeVersions(deciding(pl, c, r), { base: r.b, our: r.o, their: r.t }, dropsMine(pl, c, r));
  keepSchemaSteps(pl, c, r, to);
  writeUnlessStored(pl, c, r, to);
}

// The source removed a table where the target added or changed rows.
const dropsMine = (pl: Planning, c: Changed, r: Versions) =>
  r.cat && !r.t && pl.mine.some((m) => m.tbl === c.uid && !!m.to_id);

// Written when it differs from the stored row, or when it was replayed (prepared again: formula values, notes).
function writeUnlessStored(pl: Planning, c: Changed, r: Versions, to: V): void {
  const unchanged = same(to, r.stored) && !(to && pl.replayed.has(c.uid + 'o'));
  if (!unchanged) {
    pl.writes.push({ tbl: c.tbl, uid: c.uid, table: r.table, ours: r.stored, to });
  }
}

function versionsOf(pl: Planning, c: Changed): Versions {
  const cat = c.tbl === CATALOG;
  const key = cat ? c.uid : c.tbl;
  const view = viewOf(pl.rules, c.tbl, pl.steps.has(c.tbl));
  const o = view(replayedAs(pl, c.uid + 'o', ourRow(pl, c)));
  const b = tookBefore(pl, c) ? o : view(replayedAs(pl, c.uid + 'b', row(c.from_id, c.from_data)));
  const t = view(row(c.to_id, c.to_data));
  return { cat, key, table: pl.names.get(key)!, view, stored: storedView(pl, c), o, b, t };
}

// A version the steps replayed is read as replayed.
function replayedAs(pl: Planning, k: string, v: V): V {
  if (!v || !pl.replayed.has(k)) {
    return v;
  }

  return { id: v.id, data: pl.replayed.get(k) };
}

const itemNames = (r: Versions, c: Changed, i: Item) => i.t === r.key && (i.u === undefined || i.u === c.uid);

// A table the selection leaves out: its steps are checked against the steps taken (plan.ts).
function skip(pl: Planning, c: Changed, r: Versions): void {
  if (r.cat) {
    pl.skipped.push([r.table, stepsAfter(pl.now.get(c.uid)?.data.log, c.to_data?.log)]);
  }
}

// Only fields picked: the base with the source's values at those paths.
function fieldsPicked(r: Versions, picked: Item[]): V {
  return r.b && { id: r.b.id, data: picked.reduce((d, s) => graft(d, r.t?.data, s.path!), r.b.data) };
}

// Both sides added a row with one id and equal data.
function bothAddedEqual(pl: Planning, c: Changed, r: Versions): boolean {
  const twin = !r.cat && !r.b && !r.o && pl.mine.find((m) => m.tbl === c.tbl && !m.from_id && m.to_id === r.t?.id);
  return !!twin && same(r.view(row(twin.to_id, twin.to_data)), r.t);
}

// A conflict is decided by the first resolution naming it or a part above it; else it is reported.
function deciding(pl: Planning, c: Changed, r: Versions): Deciding {
  return {
    byKey: (path) => !r.cat && !pl.rules.unit(c.tbl, path),
    decide: (path = []) => {
      const res = pl.resolve.find((x) => itemNames(r, c, x) && (x.path ?? []).every((k, i) => path[i] === k));
      if (!res) {
        pl.conflicts.push(conflictAt(r, path));
      }

      return res?.take === 'theirs';
    },
  };
}

function conflictAt(r: Versions, path: string[]): Select {
  const conflict: Select = { table: r.table };
  if (!r.cat) {
    conflict.id = (r.o ?? r.t ?? r.b)!.id;
  }

  if (path.length) {
    conflict.path = path;
  }

  return conflict;
}

// A table whose schema the merge takes from the source replays the source's steps on the target's rows.
function keepSchemaSteps(pl: Planning, c: Changed, r: Versions, to: V): void {
  if (r.cat && r.stored && to && r.t && same(to.data, r.t.data)) {
    pl.steps.set(c.uid, {
      o: stepsAfter(r.stored.data.log, r.t.data.log),
      b: stepsAfter(c.from_data?.log, r.t.data.log),
    });
  }
}
