import { CATALOG, changedPage, type Candidate } from '../../../versioning/versions/index.ts';
import type { ChangedRow } from './aligned.ts';
import { changeOf, stepsField, type Entry } from './change.ts';
import { exact } from './exact.ts';
import { points } from './points.ts';
import { stepsOf, type Reading } from './reading.ts';
import { rowEntries } from './rows.ts';
import { past, type Position } from './walk.ts';

export type Found = Entry & { at: Position };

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
