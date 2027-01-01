import type pg from 'pg';
import type { LogEntry } from '../../../foundation/types/index.ts';
import type { Point, Q, Stored } from '../../../foundation/db/index.ts';
import type { CtxOf, Plugin } from '../../../runtime/plugin-host/index.ts';
import { catalog, noTable, type Schemas } from '../../../data/tables/index.ts';
import type { Edges } from '../../../data/refs/index.ts';
import { isAncestorPoint } from '../../../versioning/branches/index.ts';
import { stepsAfter } from '../migration-log.ts';

export type Uses = { db: pg.Pool; plugins: Plugin[]; schemas: Schemas; edges: Edges; ctxOf: CtxOf };

export type Span = { from: Point; to: Point };

export type Table = Awaited<ReturnType<Schemas['tables']>>[number];

// `forward`: `from` is an ancestor point of `to`, so origins can be told.
export type Reading = Span & {
  engine: Uses;
  q: Q;
  catalogs: { from: Stored[]; to: Stored[] };
  tables: { from: Table[]; to: Table[] };
  forward: boolean;
};

export async function readingOf(engine: Uses, q: Q, span: Span, names?: string[]) {
  const catalogs = { from: (await catalog(q, span.from, true)).content, to: (await catalog(q, span.to, true)).content };
  const tables = { from: await engine.schemas.tables(q, span.from), to: await engine.schemas.tables(q, span.to) };
  const tbls = names?.map((name) => uidOf(tables, name)) ?? null;
  const forward = await isAncestorPoint(q, span.from, span.to);
  const reading: Reading = { ...span, engine, q, catalogs, tables, forward };
  return { reading, tbls };
}

function uidOf(tables: Reading['tables'], name: string): string {
  const uid = [...tables.to, ...tables.from].find((t) => t.name === name)?.uid;
  if (uid === undefined) {
    throw noTable(name);
  }

  return uid;
}

// The steps of a table's log at `to` after its log at `from`: none when a side lacks it, null when the logs diverged.
export function stepsOf(reading: Reading, uid: string): LogEntry[] | null {
  const was = reading.catalogs.from.find((r) => r.uid === uid)?.data;
  const now = reading.catalogs.to.find((r) => r.uid === uid)?.data;
  return was && now ? stepsAfter(was.log, now.log) : [];
}
