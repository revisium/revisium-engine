import { isDeepStrictEqual as same } from 'node:util';
import type { Path } from '../../../foundation/types/types.ts';
import type { Node } from '../../../foundation/schema-model/tree.ts';
import type { Point } from '../../../foundation/db/index.ts';
import { readable } from '../../../data/refs/encode.ts';
import { unitIn } from '../units.ts';
import { alignedSides, type ChangedRow, type Sides } from './aligned.ts';
import { changeOf, type Entry } from './change.ts';
import { originsOf, type OriginOf } from './origins.ts';
import { points, valueAt, type Place } from './points.ts';
import type { Reading } from './reading.ts';

type Shown = Map<string, unknown>;

type Showing = { sides: Sides; shown: { from: Shown; to: Shown }; originOf: OriginOf; unit: (p: Path) => boolean };

// Rows equal after alignment are left out.
export async function rowEntries(reading: Reading, uid: string, rs: ChangedRow[]): Promise<Entry[]> {
  const sides = await alignedSides(reading, uid, rs);
  const originOf = await originsOf(reading, sides);
  const from = await shownAt(reading, reading.from, fromNodes(sides), sides.a);
  const to = await shownAt(reading, reading.to, sides.ns, sides.b);
  const showing = { sides, shown: { from, to }, originOf, unit: unitIn(reading.engine.edges, sides.ns) };
  return rs.flatMap((r) => rowEntry(r, showing));
}

function fromNodes(sides: Sides): Node[] {
  if (sides.shape.length || !sides.f) {
    return sides.ns;
  }

  return sides.f.nodes;
}

async function shownAt(reading: Reading, p: Point, ns: Node[], data: Map<string, unknown>): Promise<Shown> {
  const rows = [...data].map(([k, d]) => ({ k, data: d }));
  const shown = await readable(reading.engine.edges, reading.engine.ctxOf(reading.q, p), ns, rows);
  return new Map(shown.map((r) => [r.k, r.data]));
}

function rowEntry(r: ChangedRow, showing: Showing): Entry[] {
  const { sides } = showing;
  const ps = points(sides.a.get(r.uid), sides.b.get(r.uid), showing.unit);
  const note = noteOf(r);
  if (!ps.length && r.from_id === r.to_id && !note) {
    return [];
  }

  const entry: Entry = {
    key: `${r.tbl}.${r.uid}`,
    table: (sides.t ?? sides.f)!.name,
    id: r.to_id ?? r.from_id,
    ...changeOf(r),
    fields: ps.map((p) => fieldOf(r.uid, p, showing)),
  };
  if (note) {
    entry.note = note;
  }

  return [entry];
}

function noteOf(r: ChangedRow): { before: unknown; after: unknown } | undefined {
  const before = r.from_note ?? null;
  const after = r.to_note ?? null;
  return same(before, after) ? undefined : { before, after };
}

function fieldOf(uid: string, p: Place, showing: Showing) {
  const field: Record<string, unknown> = { path: p.path };
  if ('before' in p) {
    field.before = valueAt(showing.shown.from.get(uid), p.path);
  }

  if ('after' in p) {
    field.after = valueAt(showing.shown.to.get(uid), p.path);
  }

  field.origin = showing.originOf(uid, p.path);
  return field;
}
