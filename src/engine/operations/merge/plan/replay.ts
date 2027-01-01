import { EngineError, type LogOp } from '../../../foundation/types/index.ts';
import { replay } from '../../migrations/index.ts';
import { logOps } from '../../changes/index.ts';
import { row, targetChanged, type Changed, type Planning, type Steps } from './state.ts';
import { tookBefore } from './derived-free.ts';

const ROW_OPS = ['add', 'remove', 'move', 'cast', 'encode', 'decode'];

// Replayed per table with steps: the target and base views of a row both sides changed; every other row the target
// added or changed since the base.
export async function replaySteps(pl: Planning): Promise<void> {
  const sourced = new Set(pl.changes.map((c) => c.uid));
  for (const [tbl, s] of pl.steps) {
    const both = pl.changes.filter((c) => changedOnBoth(pl, tbl, c));
    if (both.length > 0 && s.b?.length) {
      await replayBases(pl, s, both);
    }

    if (s.o?.length) {
      await replayTargetRows(pl, tbl, targetRows(pl, tbl, both, sourced), both);
    }
  }
}

// The base views follow the source's steps also when the target holds them already.
const changedOnBoth = (pl: Planning, tbl: string, c: Changed) =>
  c.tbl === tbl && targetChanged(pl, c) && pl.now.get(c.uid)?.data && !tookBefore(pl, c) && !pl.placedOn.has(tbl);

async function replayBases(pl: Planning, s: Steps, both: Changed[]): Promise<void> {
  const bases = Object.fromEntries(both.filter((c) => c.from_id).map((c) => [c.uid + 'b', c.from_data]));
  for (const r of await replay(pl.q, pl.ours, { ops: logOps(s.b!), rows: bases })) {
    pl.replayed.set(r.k, r.data);
  }
}

// A row both sides changed is kept as replayed for its merge; any other is a write.
async function replayTargetRows(pl: Planning, tbl: string, rows: string | string[], both: Changed[]): Promise<void> {
  const out = await replayOnTarget(pl, tbl, rows);
  const bothUids = new Set(both.map((c) => c.uid));
  for (const r of out) {
    if (bothUids.has(r.k)) {
      pl.replayed.set(r.k + 'o', r.data);
    } else {
      pl.writes.push({ tbl, uid: r.k, table: pl.names.get(tbl)!, ours: row(r.id, null), to: row(r.id, r.data) });
    }
  }
}

// A table a definition's steps were placed on: every row (the table's uid); else the rows the target added or changed
// that the source did not (`sourced`: the uids of the source's changes), and those both changed.
function targetRows(pl: Planning, tbl: string, both: Changed[], sourced: Set<string>): string | string[] {
  if (pl.placedOn.has(tbl)) {
    return tbl;
  }

  const ownChange = (c: Changed) => c.tbl === tbl && c.to_id && !sourced.has(c.uid);
  return [...pl.mine.filter(ownChange).map((c) => c.uid), ...both.map((c) => c.uid)];
}

async function replayOnTarget(pl: Planning, tbl: string, rows: string | string[]) {
  if (!rows.length) {
    return [];
  }

  const ops = logOps(pl.steps.get(tbl)!.o);
  refuseUnreproducible(pl, tbl, ops);
  const out = await replay(pl.q, pl.ours, { ops, rows });
  const table = pl.names.get(tbl)!;
  for (const r of out) {
    pl.replayed.set(r.k, r.data);
    if (r.bad) {
      pl.failed.push({ table, id: r.id ?? pl.now.get(r.k.slice(0, -1))!.id! });
    }

    if (r.lost && !pl.allowLoss) {
      pl.lost.push({ table, id: r.id! });
    }
  }

  return out;
}

// A formula the steps froze cannot be reproduced on rows the source never computed it for: refused, unless the
// target's schema holds it as frozen and no row op precedes.
function refuseUnreproducible(pl: Planning, tbl: string, ops: LogOp[]): void {
  const unreproducible = (x: LogOp, i: number) =>
    x.op === 'derived' && !x.on && (ops.slice(0, i).some((y) => ROW_OPS.includes(y.op)) || !pl.rules.kept(tbl, x));
  const m = ops.find(unreproducible);
  if (!m) {
    return;
  }

  const table = pl.names.get(tbl)!;
  throw new EngineError(
    'unsupported',
    `${table}.${m.path.join('.')} stops being computed in the merged steps; commit the target's rows under the source ` +
      `schema: merge before the field stops being a formula, or resolve the table by theirs`,
    [{ table, path: m.path }],
  );
}
