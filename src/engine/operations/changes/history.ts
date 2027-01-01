import type pg from 'pg';
import {
  EngineError,
  type At,
  type HistoryEntry,
  type HistoryOptions,
  type LogEntry,
} from '../../foundation/types/index.ts';
import { readPage } from '../../foundation/types/index.ts';
import { changed } from '../../foundation/row-data/index.ts';
import { type Point, type Q, type Scope, snapshot } from '../../foundation/db/index.ts';
import { CATALOG } from '../../versioning/versions/index.ts';
import { revisionBefore } from '../../versioning/branches/index.ts';
import { tableOnly } from '../../data/tables/index.ts';
import { historyRows, lastUidOf, type HistoryRow } from './store/history.ts';

type Read = { table: string; o: HistoryOptions; withRows: boolean };

export async function historyAt(db: pg.Pool, s: Scope, of: { at: At; table: string }, o: HistoryOptions = {}) {
  tableOnly(of.table);
  return snapshot(db, s, of.at, async (q, p) => {
    const draft = String(p.rev);
    const read = (n: number) => history(q, p, { table: of.table, o }, n);
    return readPage(o.limit, read, (e) => e.rev ?? draft);
  });
}

async function history(q: Q, p: Point, subject: Omit<Read, 'withRows'>, limit: number): Promise<HistoryEntry[]> {
  const id = subject.o.id;
  const tbl = await uidOf(q, p, CATALOG, subject.table);
  const uid = id === undefined ? tbl : await uidOf(q, p, tbl, id);
  const read = { ...subject, withRows: id === undefined && !!subject.o.rowCounts };
  const rows = await historyRows(q, p, { uid, withRows: read.withRows, before: revisionBefore(subject.o), limit });
  return rows.map((r) => entryOf(r, read));
}

async function uidOf(q: Q, p: Point, tbl: string, id: string): Promise<string> {
  const uid = await lastUidOf(q, p, tbl, id);
  if (!uid) {
    throw new EngineError('not_found', `no such ${tbl === CATALOG ? 'table' : 'row'}: ${id}`);
  }

  return uid;
}

function entryOf(r: HistoryRow, read: Read): HistoryEntry {
  const kind = kindOf(r);
  const entry = pointOf(r, read);
  if (kind) {
    entry.kind = kind;
  }

  if (kind === 'changed') {
    addChangeDetails(entry, r, read);
  }

  if (read.withRows) {
    entry.rows = r.rows;
  }

  const log = read.o.id === undefined ? newSteps(r) : [];
  if (log.length) {
    entry.log = log;
  }

  return entry;
}

function pointOf(r: HistoryRow, read: Read): HistoryEntry {
  return {
    rev: r.at === null ? null : r.rev,
    draft: r.at === null,
    branch: r.branch,
    committedAt: r.at?.toISOString() ?? null,
    ...subjectOf((r.id ?? r.pid ?? r.name) as string, read),
  };
}

function addChangeDetails(entry: HistoryEntry, r: HistoryRow, read: Read): void {
  if (r.id !== r.pid) {
    entry.renamedFrom = r.pid!;
  }

  if (read.o.fields) {
    entry.changedFields = changed(r.pdata, r.data);
  }
}

function kindOf(r: HistoryRow): HistoryEntry['kind'] {
  if (!r.own) {
    return undefined;
  }

  if (r.id === null) {
    return 'removed';
  }

  return r.pid === null ? 'added' : 'changed';
}

function subjectOf(name: string, read: Read): { table: string; id?: string } {
  if (read.o.id === undefined) {
    return { table: name };
  }

  return { table: read.table, id: name };
}

// The migration steps a table's catalog version holds and the version before it does not.
function newSteps(r: HistoryRow): LogEntry[] {
  return (r.data?.log ?? []).filter((e) => !r.pdata?.log?.some((x) => x.g === e.g));
}
