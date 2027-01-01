import { EngineError, type NewProject } from '../../foundation/types/index.ts';
import type { Q, Scope } from '../../foundation/db/index.ts';
import { identify } from '../../foundation/schema-model/index.ts';
import { writeTransaction, noted, pending } from '../../versioning/call-context/index.ts';
import {
  commitDraft,
  insertProject,
  liveProject,
  lockDraft,
  projects,
  revisionOf,
} from '../../versioning/branches/index.ts';
import { afterCommit, projectRetention } from '../../operations/retention/index.ts';
import { BUILTIN, addDefinition, addTable, writeCatalog, type Schemas } from '../../data/tables/index.ts';
import { methodsOf, type Ctx } from '../../runtime/plugin-host/index.ts';
import type { Core } from '../compose/compose.ts';
import { DEFAULT, scoped } from './project.ts';

// The first revision of a project holds the built-ins of the engine's plugins: a revert never takes them.
export async function newProject(schemas: Schemas, q: Q, name: string, root = 'main'): Promise<Scope> {
  const s = await insertProject(q, name, root);
  noted('scope', () => ({ project: s.project }));
  const p = await lockDraft(q, s, root);
  await writeCatalog(
    q,
    p,
    Object.entries(schemas.shipped).map(([id, schema]) => ({ id, data: { schema: identify(schema) } })),
  );
  await commitDraft(q, p, afterCommit(p.branch));
  return s;
}

// The projects are the root's only, and its `with`'s; init and close stay the host's, outside the hook.
export function admin(core: Core) {
  const { db, work } = core;
  return {
    projects: (o: { deleted?: boolean } = {}) => projects(db, !!o.deleted),
    createProject: (name: string, o: NewProject = {}) => createProject(core, name, o),
    revision: (rev: string) => revisionOf(db, rev),
    async project(name: string) {
      const {
        rows: [p],
      } = await liveProject(db, name);
      if (!p) {
        throw new EngineError('not_found', `no such project: ${name}`);
      }
      return scoped(core, { project: p.id }, name);
    },
    ...projectRetention(db, work),
    ...Object.assign({}, ...core.storages.map((s) => methodsOf(s.admin?.(core.outside(DEFAULT)) ?? {}))),
  };
}

// One transaction: a refused seed leaves no project.
function createProject(core: Core, name: string, { root = 'main', ...seed }: NewProject) {
  return writeTransaction(core.db, async (c) => {
    const scope = await newProject(core.schemas, c, name, root);
    const ctx = await core.draftContext(c, scope, root, 'createTable');
    await addSeed(core, ctx, seed);
    return { name, ...pending() };
  });
}

// Built-ins of the seed are skipped: the project has the engine's.
async function addSeed(core: Core, ctx: Ctx, seed: NewProject): Promise<void> {
  const own = (seed.definitions ?? []).filter((d) => !d.name.startsWith(BUILTIN));
  for (const d of own) {
    await addDefinition(core, ctx, d.name, d.schema);
  }
  for (const [n, schema] of Object.entries(seed.tables ?? {})) {
    await addTable(core, ctx, n, schema);
  }
}
