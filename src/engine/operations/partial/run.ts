import type pg from 'pg';
import type { Sql } from 'sql-template-tag';
import type { Select } from '../../foundation/types/types.ts';
import type { Point, Q } from '../../foundation/db/index.ts';
import type { CtxOf, Plugin } from '../../runtime/plugin-host/index.ts';
import { catalog, type Schemas } from '../../data/tables/catalog.ts';
import type { Edges } from '../../data/refs/edges.ts';
import type { WritePath } from '../../data/rows/write.ts';
import { lockBranch } from '../../versioning/branches/index.ts';
import { CATALOG, rowsAt } from '../../versioning/versions/index.ts';
import { writtenAt } from './store/partial.ts';
import type { Item } from './selection.ts';

// The parts a partial commit or revert uses; `afterCommit`: what a commit's statement also queues.
export type Uses = {
  plugins: Plugin[];
  hooks: Plugin[];
  schemas: Schemas;
  edges: Edges;
  path: WritePath;
  ctxOf: CtxOf;
  afterCommit: (branch: number) => Sql;
};

// A partial commit or revert of a selection; a commit's revision keeps `message`.
export type Part = { select: Select[] | Item[]; commit: boolean; message?: string };

// A version written at the Draft number; `was`: its row's id at Head.
export type Change = { uid: string; tbl: string; id: string | null; was?: string | null };

export type Rows = Awaited<ReturnType<typeof rowsAt>>;

type Names = Map<string, string>;

// A partial commit or revert under way: the locked Draft's changes and the names of its tables at Head and in the Draft.
export type Run = {
  c: pg.PoolClient;
  commit: boolean;
  message?: string;
  branch: number;
  draft: Point;
  head: Point;
  migrated: string[];
  all: Change[];
  atHead: Names;
  atDraft: Names;
  names: Names;
  byName: Names;
};

// The Draft's compiled tables by uid.
export type Drafted = Map<string, Awaited<ReturnType<Schemas['tables']>>[number]>;

export async function startRun(c: pg.PoolClient, branch: number, part: Pick<Part, 'commit' | 'message'>): Promise<Run> {
  const {
    rows: [b],
  } = await lockBranch(c, branch);
  const draft: Point = { branch: b.id, rev: b.draft };
  const head: Point = { branch: b.id, rev: b.head };
  const all: Change[] = await writtenAt(c, draft);
  await withHeadIds(
    c,
    head,
    all.filter((x) => x.tbl === CATALOG),
  );
  const [atHead, atDraft] = [await tablesAt(c, head), await tablesAt(c, draft)];
  return {
    c,
    commit: part.commit,
    message: part.message,
    branch: b.id,
    draft,
    head,
    migrated: b.migrated ? b.migrated_tables : [],
    all,
    atHead,
    atDraft,
    names: new Map([...atHead, ...atDraft]),
    // a name as the Draft holds it, else as the Head held it (a table renamed or deleted in the Draft)
    byName: new Map([...holders(atHead), ...holders(atDraft)]),
  };
}

// Compiled once the selection is resolved: a selection refused there is refused before any schema is compiled.
export async function draftTables(engine: Uses, run: Run): Promise<Drafted> {
  return new Map((await engine.schemas.tables(run.c, run.draft)).map((t) => [t.uid, t]));
}

// The Head rows of these changes, each change given its Head id.
export async function withHeadIds(q: Q, head: Point, xs: Change[]): Promise<Rows> {
  const prev = await rowsAt(
    q,
    head,
    xs.map((x) => x.uid),
  );
  for (const x of xs) {
    x.was = prev.get(x.uid)?.id ?? null;
  }

  return prev;
}

export const tablesAt = async (q: Q, p: Point): Promise<Names> =>
  new Map((await catalog(q, p)).content.map((r) => [r.uid, r.id]));

export const holders = (at: Names) => new Map([...at].map(([uid, name]) => [name, uid]));

export const uidsOf = (xs: Change[]) => xs.map((x) => x.uid);
