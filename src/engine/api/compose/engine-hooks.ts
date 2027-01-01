import { EngineError } from '../../foundation/types/index.ts';
import { DEFINITION, version, type Node } from '../../foundation/schema-model/index.ts';
import type { Ctx, Event, Plugin } from '../../runtime/plugin-host/index.ts';
import { CATALOG, getRow } from '../../versioning/versions/index.ts';
import { kindOf, type Schemas } from '../../data/tables/index.ts';
import { indexHooks, registerIndexes, specsOfTable } from '../../data/indexes/index.ts';
import type { Edges } from '../../data/refs/index.ts';

// A built-in at another version than the code's: its rows are not prepared (put, merge, partial field, a job) before
// `upgrade`.
export function builtInsCurrent(schemas: Schemas): Plugin {
  return {
    keyword: DEFINITION,
    async prepare(_: Ctx, e: Event) {
      const old = e.kind === 'rows' && e.nodes.find((n) => outdated(schemas, n));
      if (old) {
        throw new EngineError(
          'upgrade_required',
          `${e.table} uses ${old.owner} version ${version(old.schema)}; upgrade the branch first`,
          [{ table: old.owner! }],
        );
      }
    },
  } as Plugin;
}

const outdated = (schemas: Schemas, n: Node) =>
  n.ptr === '' && (n.owner as string) in schemas.shipped && version(n.schema) !== version(schemas.shipped[n.owner!]);

// Inside a job the job registers the indexes of the schema it writes.
export function indexesHook(edges: Edges): Plugin {
  return {
    ...indexHooks,
    async after(ctx: Ctx, e: Event) {
      await indexHooks.after(ctx, e);
      if (e.kind === 'schema' && kindOf(e.table) === 'table' && !ctx.job) {
        await registerIndexes(
          ctx.q,
          ctx.p.branch,
          (await getRow(ctx.q, ctx.p, CATALOG, e.table))!.uid,
          specsOfTable(edges, e.schema),
        );
      }
    },
  } as Plugin;
}
