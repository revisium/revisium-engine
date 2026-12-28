import type { Q, Scope } from '../../foundation/db/index.ts';
import type { BranchInfo } from '../../foundation/types/index.ts';
import { alive } from './projects.ts';
import { branchList } from './store/branches.ts';
import { projectList } from './store/projects.ts';

// A branch or project as listed: `deletedAt` once deleted.
const listed = ({ deleted, ...x }: any) => (deleted ? { ...x, deletedAt: (deleted as Date).toISOString() } : x);

// The branches of a live project (deleted: not_found).
export const branches = (q: Q, s: Scope, deleted = false): Promise<BranchInfo[]> =>
  alive(q, s.project).then(async () => (await branchList(q, s.project, deleted)).rows.map(listed));

// The projects, live or deleted, by name.
export const projects = async (q: Q, deleted = false) => (await projectList(q, deleted)).rows.map(listed);

export const branchInfo = async (q: Q, s: Scope, name: string) => (await branches(q, s)).find((b) => b.name === name)!;
