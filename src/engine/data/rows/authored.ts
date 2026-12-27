// Rows a client writes: puts, a rename or a removal, a copy, a batch of several tables. Names in the data are encoded
// against the batch and the store; an expected version is checked first, in the Draft as read.
import { randomUUID } from 'node:crypto';
import {
  EngineError,
  type Batch,
  type Expect,
  type PutExpect,
  type Row,
  type Written,
} from '../../foundation/types/types.ts';
import type { Guarded, InDraft } from '../../runtime/draft-guard/index.ts';
import type { Ctx, CtxOf, Plugin } from '../../runtime/plugin-host/index.ts';
import type { Put, Scope } from '../../foundation/db/index.ts';
import { pending } from '../../versioning/calls/index.ts';
import { rowsRefused } from '../../foundation/kit/data.ts';
import type { Node } from '../../foundation/schema-model/tree.ts';
import { getRow, moveRow } from '../../versioning/versions/index.ts';
import type { Compiled, Schemas } from '../tables/catalog.ts';
import type { Edges } from '../refs/edges.ts';
import { encodeNames } from '../refs/encode.ts';
import { shown, versionsOf } from '../reads/rows.ts';
import type { WritePath } from './write.ts';

export const LIST = 2_000; // ids in one row call (an id list, a batch)
type Uses = {
  plugins: Plugin[];
  schemas: Schemas;
  edges: Edges;
  path: WritePath;
  ctxOf: CtxOf;
  inDraft: InDraft;
  inDraftExclusively: InDraft;
};

// Rows authored by a client, of one or more tables, as one unit: names encoded against the batch and the store, every
// table prepared (a formula's forward read sees the batch's rows) and staged, then every table verified (its dependants,
// batch rows too, recomputed on the complete state). Returns the rows written, per table, with their uids.
export async function writeAuthored(
  { schemas, edges, path }: Pick<Uses, 'schemas' | 'edges' | 'path'>,
  ctx: Ctx,
  parts: { table: string; rows: Put[] }[],
) {
  const ts = await Promise.all(parts.map((x) => schemas.table(ctx.q, ctx.p, x.table)));
  const out = await encodeNames(
    edges,
    ctx,
    ts.map((t, i) => ({ t, rows: parts[i].rows })),
  );
  const unwritten = new Map(out.flatMap(({ t, rows }) => rows.map((r) => [r.uid!, { ...r, uid: r.uid!, tbl: t.uid }])));
  const view = {
    ...ctx,
    store: {
      ...ctx.store,
      byUid: async (us: string[]) => [
        ...us.flatMap((u) => unwritten.get(u) ?? []),
        ...(await ctx.store.byUid(us.filter((u) => !unwritten.has(u)))),
      ],
    },
  };
  await path.write(
    ctx,
    out.map(({ t, rows }) => ({ name: t.name, t, rows })),
    { view },
  );
  return out;
}

// What a row write returns: the versions its rows of each table show now (`table`: named in a batch's items), and the
// recomputes it started.
type Done = { t: { name: string; nodes: Node[] }; rows: { id: string; uid?: string }[] }[];
async function written(engine: Pick<Uses, 'plugins' | 'edges' | 'ctxOf'>, ctx: Ctx, parts: Done, named = false) {
  const items = [];
  for (const { t, rows } of parts) {
    const uids = rows.map((r) => r.uid!);
    const versions = await versionsOf(engine, ctx.q, ctx.p, t.nodes, uids);
    items.push(...rows.map((r, i) => ({ ...(named && { table: t.name }), id: r.id, version: versions[i] })));
  }
  return { items, ...pending() };
}
export const one = ({ items: [r], ...rest }: { items: { version: string }[]; pending?: string[] }): Written => ({
  version: r.version,
  ...rest,
});

// Rows with an expected version must still show that version in the Draft, as read (references by the ids they show; the
// branch is locked exclusively, so no other write lands between this check and the write). A create-only row (`expect:
// null`) must not exist: `exists`, refused after the stale versions.
export async function expect(
  engine: Pick<Uses, 'plugins' | 'edges' | 'ctxOf'>,
  ctx: Ctx,
  t: { uid: string; nodes: Node[] },
  name: string,
  rows: ({ id: string } & PutExpect)[],
) {
  const versionShown = async (id: string) => {
    const row = await getRow(ctx.q, ctx.p, t.uid, id);
    const [readable] = await shown(engine, ctx.q, ctx.p, t.nodes, row ? [row] : []);
    return readable?.version;
  };
  const stale: { table: string; id: string }[] = [];
  const taken: { table: string; id: string }[] = [];
  for (const r of rows) {
    if (r.expect === undefined) continue;
    const version = await versionShown(r.id);
    const createOnly = r.expect === null;
    if (createOnly && version !== undefined) taken.push({ table: name, id: r.id });
    if (!createOnly && version !== r.expect) stale.push({ table: name, id: r.id });
  }
  refuseRows('conflict', 'changed since read', stale);
  refuseRows('exists', 'rows exist', taken);
}
function refuseRows(code: 'conflict' | 'exists', reason: string, rows: { table: string; id: string }[]) {
  if (rows.length) throw new EngineError(code, `${reason}: ${rows.map((r) => r.id).join(', ')}`, rows);
}

// Rows of table `t` by id; an id no row holds is not_found.
export async function byIds(ctx: Ctx, t: Compiled, name: string, ids: string[]) {
  const rows = await ctx.store.byId(t.uid, ids);
  const missing = ids.filter((id) => !rows.some((r) => r.id === id));
  if (missing.length)
    throw rowsRefused(
      'not_found',
      `no such rows in ${name}`,
      missing.map((id) => ({ table: name, id })),
    );
  return rows;
}

export const writeRows = (
  engine: Uses,
  s: Scope,
  branch: string,
  op: Guarded,
  name: string,
  rows: (Row & PutExpect)[],
) => {
  const checked = rows.some((r) => r.expect !== undefined);
  // A create-only row needs no exclusive lock: of two creates at once, the second's insert is refused (conflict).
  const versioned = rows.some((r) => typeof r.expect === 'string');
  const change = async (ctx: Ctx) => {
    if (rows.length > LIST) throw new EngineError('too_large', `more than ${LIST} rows: import is for that`);
    if (checked) await expect(engine, ctx, await engine.schemas.table(ctx.q, ctx.p, name), name, rows);
    const out = await writeAuthored(engine, ctx, [{ table: name, rows: rows.map(({ expect: _, ...r }) => r) }]);
    return written(engine, ctx, out);
  };
  if (versioned) {
    return engine.inDraftExclusively(s, branch, op, change);
  }

  return engine.inDraft(s, branch, op, change);
};

// A rename writes the row only: references hold its identity.
export async function moveIn(
  engine: Uses,
  s: Scope,
  branch: string,
  name: string,
  id: string,
  to: string | null,
  o: Expect = {},
): Promise<Written> {
  const op = to === null ? 'remove' : 'rename';
  const change = async (ctx: Ctx) => {
    const t = await engine.schemas.table(ctx.q, ctx.p, name);
    await expect(engine, ctx, t, name, [{ id, ...o }]);
    const moved = () => moveRow(ctx.q, ctx.p, { tbl: t.uid, id }, to);
    const uid = await engine.path.around(ctx, { kind: 'row', table: name, id, to }, moved);
    return one(await written(engine, ctx, [{ t, rows: [{ id: to ?? id, uid }] }]));
  };
  if (o.expect !== undefined) {
    return engine.inDraftExclusively(s, branch, op, change);
  }

  return engine.inDraft(s, branch, op, change);
}

// A new row (own identity, history, times) with the stored data of `id` (its expected version: the source's): links and
// references as they are, files shared (`restore`).
export const copyRow = (engine: Uses, s: Scope, branch: string, name: string, id: string, to: string, o: Expect = {}) =>
  engine.inDraftExclusively(s, branch, 'copy', async (ctx) => {
    const t = await engine.schemas.table(ctx.q, ctx.p, name);
    await expect(engine, ctx, t, name, [{ id, ...o }]);
    const [src] = await byIds(ctx, t, name, [id]);
    const taken = (await ctx.store.byId(t.uid, [to])).length > 0;
    if (taken) throw new EngineError('exists', `row exists: ${to}`, [{ table: name, id: to }]);
    const copy = { uid: randomUUID(), id: to, data: src.data };
    await engine.path.write(ctx, [{ name, rows: [copy] }], { event: { restore: true } });
    return one(await written(engine, ctx, [{ t, rows: [copy] }]));
  });

// Rows of several tables as one unit: every expect checked first, then every row given once and every
// removed row present, puts through writeAuthored (they may link each other), then the removals staged and verified
// together (features/rows/write.ts replace).
export const batch = (engine: Uses, s: Scope, branch: string, changes: Batch) =>
  engine.inDraftExclusively(s, branch, 'batch', async (ctx) => {
    const all = changes.flatMap((x) =>
      [...(x.put ?? []), ...(x.remove ?? [])].map((r) => JSON.stringify({ table: x.table, id: r.id })),
    );
    if (all.length > LIST)
      throw new EngineError('too_large', `more than ${LIST} rows in one batch: import is for that`);
    for (const x of changes) {
      // versions before existence: every expect of the tables there is, then a missing table
      const t = await engine.schemas.table(ctx.q, ctx.p, x.table).catch(() => undefined);
      if (t) await expect(engine, ctx, t, x.table, [...(x.put ?? []), ...(x.remove ?? [])]);
    }
    const ts: Compiled[] = [];
    for (const x of changes) ts.push(await engine.schemas.table(ctx.q, ctx.p, x.table));
    const seen = new Set<string>();
    const twice = all.find((k) => seen.size === seen.add(k).size); // the first row given a second time
    if (twice) throw rowsRefused('exists', 'a row is given twice in one batch', [JSON.parse(twice)]);
    const removed = (x: Batch[number]) => (x.remove ?? []).map((r) => r.id);
    for (const [i, x] of changes.entries()) await byIds(ctx, ts[i], x.table, removed(x)); // existence before validity
    const puts = await writeAuthored(
      engine,
      ctx,
      changes.map((x) => ({ table: x.table, rows: (x.put ?? []).map((r) => ({ id: r.id, data: r.data })) })),
    );
    const gone = [];
    for (const [i, x] of changes.entries())
      gone.push({
        name: x.table,
        was: await byIds(ctx, ts[i], x.table, removed(x)), // as the puts left them
        out: [],
      });
    await engine.path.replace(ctx, gone);
    return written(engine, ctx, puts, true);
  });
