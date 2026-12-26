// The root's own methods: the projects (on the root only, and on its `with`; init and close stay the host's, outside the
// hook) and their retention (retention.ts).
import { EngineError, type NewProject } from '../foundation/types/types.ts';
import type { Q, Scope } from '../foundation/db/store.ts';
import { transaction } from '../foundation/db/store/tx.ts';
import { identify } from '../foundation/schema-model/tree.ts';
import { projectRetention } from '../operations/retention/retention.ts';
import { projectList } from '../operations/retention/store/retention.ts';
import { commitDraft, insertProject, listed, liveProject } from '../versioning/branches/store/branches.ts';
import { revisionOf } from '../operations/merge/store/history.ts';
import { noted, pending } from '../versioning/calls/store/requests.ts';
import { lockDraft } from '../versioning/versions/store/versions.ts';
import { BUILTIN, addDefinition, addTable, writeCatalog, type Schemas } from '../data/tables/catalog.ts';
import type { Core } from './context.ts';
import { DEFAULT, scoped } from './project.ts';

// A project with its first branch `root` (and its lineage row), in the caller's transaction; its first revision holds the
// built-ins of the engine's plugins (a revert never takes them). Returns its scope.
export async function newProject(schemas: Schemas, q: Q, name: string, root = 'main'): Promise<Scope> {
  const s = await insertProject(q, name, root);
  noted('scope', () => ({ project: s.project }));
  const p = await lockDraft(q, s, root);
  await writeCatalog(
    q,
    p,
    Object.entries(schemas.shipped).map(([id, schema]) => ({ id, data: { schema: identify(schema) } })),
  );
  await commitDraft(q, p);
  return s;
}

export function admin(core: Core) {
  const { db, schemas, inTx, work } = core;
  return {
    projects: async (o: { deleted?: boolean } = {}) => (await projectList(db, !!o.deleted)).rows.map(listed),
    // The project, its first branch and the seed in its Draft (definitions, then tables, through the write path), in one
    // transaction: a refused seed leaves no project. Built-ins of the seed are skipped: the project has the engine's.
    createProject: (name: string, { root = 'main', ...seed }: NewProject = {}) =>
      transaction(db, async (c) =>
        inTx(c, await newProject(schemas, c, name, root), root, 'createTable', async (ctx) => {
          const own = (seed.definitions ?? []).filter((d) => !d.name.startsWith(BUILTIN));
          for (const d of own) await addDefinition(core, ctx, d.name, d.schema);
          for (const [n, schema] of Object.entries(seed.tables ?? {})) await addTable(core, ctx, n, schema);
          return { name, ...pending() };
        }),
      ),
    revision: (rev: string) => revisionOf(db, rev),
    async project(name: string) {
      const {
        rows: [p],
      } = await liveProject(db, name);
      if (!p) throw new EngineError('not_found', `no such project: ${name}`);
      return scoped(core, { project: p.id }, name);
    },
    ...projectRetention(db, work),
    ...Object.assign({}, ...core.storages.map((s) => s.admin?.(core.outside(DEFAULT)))), // owners' methods: the root's only
  };
}
