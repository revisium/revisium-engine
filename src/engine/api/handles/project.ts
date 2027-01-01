import type { At, Project } from '../../foundation/types/index.ts';
import { methodsOf, type Ctx } from '../../runtime/plugin-host/index.ts';
import { snapshot, type Scope } from '../../foundation/db/index.ts';
import { guard, pending } from '../../versioning/call-context/index.ts';
import { retention } from '../../operations/retention/index.ts';
import type { Core } from '../compose/compose.ts';
import { changeSetMethods } from './methods/change-sets.ts';
import { indexMethods } from './methods/indexes.ts';
import { jobMethods } from './methods/jobs.ts';
import { packageMethods } from './methods/packages.ts';
import { readMethods } from './methods/reads.ts';
import { rowMethods } from './methods/rows.ts';
import { definitionMethods, tableMethods } from './methods/schemas.ts';
import { versionMethods } from './methods/versions.ts';
import type { Scoped } from './types.ts';

export const DEFAULT: Scope = { project: 1 };

// `admin`: the root's own methods, which win over a plugin's of the same name.
export function scoped(core: Core, s: Scope, projectName: string, admin = {}) {
  const own: Scoped = { engine: core, s, project: projectName };
  const methods = projectMethods(own);
  const base = pluginBase(core, s, projectName);
  const audited = auditMember(core, base, admin);
  return guard(
    Object.assign(
      methods,
      retention(core.db, core.work, s),
      ...core.plugins.map((p) => methodsOf(p.api?.(base) ?? {})),
      admin,
      audited,
    ),
    { project: s.project, name: projectName, upkeep: core.upkeep, rec: core.rec },
    core.admit,
  ) as Project & typeof admin;
}

function projectMethods(own: Scoped) {
  return {
    ...versionMethods(own),
    ...tableMethods(own),
    ...jobMethods(own),
    ...definitionMethods(own),
    ...changeSetMethods(own),
    ...rowMethods(own),
    ...readMethods(own),
    ...packageMethods(own),
    ...indexMethods(own),
  };
}

function pluginBase(core: Core, s: Scope, projectName: string) {
  const read = <T>(at: At, fn: (ctx: Ctx) => Promise<T>) => snapshot(core.db, s, at, (q, p) => fn(core.ctxOf(q, p)));
  const write = <T extends object>(branch: string, fn: (ctx: Ctx) => Promise<T>, exclusive?: boolean) => {
    const change = async (ctx: Ctx) => ({ ...(await fn(ctx)), ...pending() });
    if (exclusive) {
      return core.inDraftExclusively(s, branch, 'plugin', change);
    }
    return core.inDraft(s, branch, 'plugin', change);
  };
  return { read, write, project: projectName, ...core.outside(s) };
}

function auditMember(core: Core, base: ReturnType<typeof pluginBase>, admin: object): object {
  const audit = core.rec?.api(base);
  if (!audit) {
    return {};
  }
  return { audit: methodsOf('projects' in admin ? audit.engine : audit.project) };
}
