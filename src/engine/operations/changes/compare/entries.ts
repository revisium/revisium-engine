import { isDeepStrictEqual as same } from 'node:util';
import type { LogEntry, Path } from '../../../foundation/types/index.ts';
import type { Node } from '../../../foundation/schema-model/index.ts';
import type { Point } from '../../../foundation/db/index.ts';
import { CATALOG, changedPage, type Candidate } from '../../../versioning/versions/index.ts';
import { readable } from '../../../data/refs/index.ts';
import { unitIn } from '../field-units.ts';
import { alignedSides, type ChangedRow, type Sides } from './aligned.ts';
import { exact } from './exact-numbers.ts';
import { originsOf, type OriginOf } from './origins.ts';
import { points, valueAt, type Place } from './points.ts';
import { stepsOf, type Reading } from './reading.ts';
import { past, type Position } from './walk.ts';

type Entry = { key: string; [k: string]: unknown };

export type Found = Entry & { at: Position };

type Shown = Map<string, unknown>;

type Showing = { sides: Sides; shown: { from: Shown; to: Shown }; originOf: OriginOf; unit: (p: Path) => boolean };

// In candidate order, each with the position just past its candidate.
export async function entriesOf(reading: Reading, pos: Position, cs: Candidate[]): Promise<Found[]> {
  const listed = cs.filter((c) => c.newest);
  const rs = await changedPage(reading.q, reading.from, reading.to, listed);
  const byKey = new Map<string, Entry>();
  for (const uid of new Set(rs.map((r) => r.tbl))) {
    for (const e of await tableEntries(
      reading,
      uid,
      rs.filter((r) => r.tbl === uid),
    )) {
      byKey.set(e.key, e);
    }
  }

  return listed.flatMap((c) => {
    const entry = byKey.get(`${c.tbl}.${c.uid}`);
    return entry ? [{ ...entry, at: past(pos, c) }] : [];
  });
}

function tableEntries(reading: Reading, uid: string, rs: ChangedRow[]): Promise<Entry[]> | Entry[] {
  if (uid === CATALOG) {
    return rs.map((r) => catalogEntry(reading, r));
  }

  return rowEntries(reading, uid, rs);
}

function catalogEntry(reading: Reading, r: ChangedRow): Entry {
  return {
    key: `${r.tbl}.${r.uid}`,
    table: r.to_id ?? r.from_id,
    ...changeOf(r),
    ...stepsField(stepsOf(reading, r.uid)),
    fields: points(exact(r.from_text)?.schema, exact(r.to_text)?.schema, () => false),
  };
}

// Rows equal after alignment are left out.
async function rowEntries(reading: Reading, uid: string, rs: ChangedRow[]): Promise<Entry[]> {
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

function changeOf(r: { from_id: string | null; to_id: string | null }) {
  if (!r.from_id) {
    return { kind: 'added' };
  }

  if (!r.to_id) {
    return { kind: 'removed' };
  }

  if (r.from_id !== r.to_id) {
    return { kind: 'changed', renamedFrom: r.from_id };
  }

  return { kind: 'changed' };
}

function stepsField(steps: LogEntry[] | null) {
  if (steps === null) {
    return { diverged: true };
  }

  return steps.length ? { steps } : {};
}
