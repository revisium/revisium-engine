import type { Point, Q } from '../../foundation/db/index.ts';
import { enqueue } from '../../runtime/jobs/index.ts';
import type { Ctx, CtxOf, Plugin } from '../../runtime/plugin-host/index.ts';
import { catalogRowWithLog } from '../../versioning/versions/index.ts';
import { writeCatalog, type Schemas } from '../../data/tables/index.ts';
import { reads, versionsOf } from '../../data/reads/index.ts';
import type { WritePath } from '../../data/rows/index.ts';
import { counts, linksFrom, references, referrers, type Edges } from '../../data/refs/index.ts';
import type { Derivation } from '../../data/recompute/index.ts';

type Parts = { plugins: Plugin[]; schemas: Schemas; edges: Edges; path: WritePath; derived: Derivation };

// Inside a job, `p` is its generation.
export function contextOf(parts: Parts): CtxOf {
  const { plugins, schemas, edges, path } = parts;
  const ctxOf: CtxOf = (q, p, job) => {
    const ctx: Ctx = {
      q,
      p,
      job,
      store: reads(q, p),
      tables: () => schemas.tables(q, p),
      versions: async (name, uids) =>
        versionsOf({ plugins, edges, ctxOf }, { q, p }, (await schemas.table(q, p, name)).nodes, uids),
      write: async (name, rows, by) => {
        await path.write(ctx, [{ name, rows }], { event: by ? { by } : {} });
      },
      setSchema: (name, edit) => editSchema(q, p, name, edit),
      enqueue: (j) => enqueue(q, p.branch, j),
      lock: (keys, exclusive) => path.lock(ctx, keys, exclusive),
      own: (s) => s.open(q, p),
      refs: refsAt(parts, () => ctx),
    };
    return ctx;
  };
  return ctxOf;
}

// The rest of the catalog row (the migration log) is kept.
async function editSchema(q: Q, p: Point, name: string, edit: (schema: any) => unknown): Promise<void> {
  const r = (await catalogRowWithLog(q, p, name))!;
  await writeCatalog(q, p, [{ id: name, data: { ...r.data, schema: edit(r.data.schema) } }]);
}

function refsAt({ edges, derived }: Parts, at: () => Ctx): Ctx['refs'] {
  return {
    referrers: (t, id, after, limit) => referrers(edges, at(), { table: t, id }, { after, limit }),
    counts: (t, id, upTo) => counts(edges, at(), { table: t, id }, upTo),
    references: (t, field, after, limit) => references(edges, at(), { table: t, field }, { after, limit }),
    linksFrom: (t, id) => linksFrom(edges, at(), { table: t, id }),
    dependants: (name, changed) => derived.dependants(at(), name, changed),
    edges: () => edges.visible(at()),
  };
}
