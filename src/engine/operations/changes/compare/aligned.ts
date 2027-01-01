import type { LogOp } from '../../../foundation/types/index.ts';
import { underPattern } from '../../../foundation/row-data/index.ts';
import type { Node } from '../../../foundation/schema-model/index.ts';
import type { changedPage } from '../../../versioning/versions/index.ts';
import { replay } from '../../migrations/index.ts';
import { logOps } from '../migration-log.ts';
import { exact } from './exact-numbers.ts';
import { stepsOf, type Reading, type Table } from './reading.ts';

export type ChangedRow = Awaited<ReturnType<typeof changedPage>>[number];

// `a`: the `from` rows in the `to` shape; `b`: the `to` rows; `full`: the `from` rows through every step (a forward read).
export type Sides = {
  f?: Table;
  t?: Table;
  ns: Node[];
  aligned: boolean;
  shape: LogOp[];
  a: Map<string, unknown>;
  b: Map<string, unknown>;
  full: Map<string, unknown>;
};

const SHAPE = ['move', 'encode', 'decode'];

export async function alignedSides(reading: Reading, uid: string, rs: ChangedRow[]): Promise<Sides> {
  const f = reading.tables.from.find((x) => x.uid === uid);
  const t = reading.tables.to.find((x) => x.uid === uid);
  const steps = stepsOf(reading, uid);
  const l = logOps(steps);
  const aligned = steps !== null && !l.some((m, i) => movesIntoRemoved(l, m, i));
  const shape = aligned ? l.filter((m) => SHAPE.includes(m.op)) : [];
  const old = rs.filter((r) => r.from_id).map((r) => r.uid);
  const through = async (ms: LogOp[]) =>
    new Map(
      (await replay(reading.q, reading.from, { ops: ms, rows: old, text: true })).map((r) => [r.k, exact(r.data)]),
    );
  const a = shape.length ? await through(shape) : new Map(rs.map((r) => [r.uid, exact(r.from_text)]));
  const b = new Map(rs.map((r) => [r.uid, exact(r.to_text)]));
  const migrates = reading.forward && l.length > shape.length;
  const full = migrates ? await through(l) : a;
  return { f, t, ns: (t ?? f)!.nodes, aligned, shape, a, b, full };
}

// The rows cannot be brought into shape by a move into a place a removal before it emptied.
function movesIntoRemoved(l: LogOp[], m: LogOp, i: number): boolean {
  return m.op === 'move' && l.slice(0, i).some((r) => r.op === 'remove' && underPattern(m.to, r.path));
}
