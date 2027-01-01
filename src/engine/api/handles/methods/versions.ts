import type {
  At,
  CompareOptions,
  CommitOptions,
  HistoryOptions,
  MergeOptions,
  Paging,
  Select,
  Wait,
} from '../../../foundation/types/index.ts';
import { readPage } from '../../../foundation/types/index.ts';
import { branches, revisionOf, revisions } from '../../../versioning/branches/index.ts';
import { merge } from '../../../operations/merge/index.ts';
import { compare, diff, historyAt } from '../../../operations/changes/index.ts';
import { commit, draft, fork, revert } from '../../../operations/drafts/index.ts';
import type { Scoped } from '../types.ts';

export function versionMethods(own: Scoped) {
  const { engine: core, s } = own;
  const { db } = core;
  return {
    branches: (o: { deleted?: boolean } = {}) => branches(db, s, o.deleted),
    fork: (name: string, from: At) => fork(own, name, from),
    commit: (branch: string, o?: CommitOptions) => commit(own, branch, o),
    revert: (branch: string, o?: { select?: Select[] } & Wait) => revert(own, branch, o),
    merge: (branch: string, from: At, o: MergeOptions = {}) => merge(core, s, { branch, from }, o),
    draft: (branch: string) => draft(own, branch),
    diff: (from: At, to: At, o?: { summary?: boolean }) => diff(db, s, { from, to }, o),
    compare: (from: At, to: At, o?: CompareOptions) => compare(core, s, { from, to }, o),
    history: (at: At, name: string, o?: HistoryOptions) => historyAt(db, s, { at, table: name }, o),
    revisions: (branch: string, o: Paging = {}) => revisionsPage(own, branch, o),
    revision: (rev: string) => revisionOf(db, rev, s).then(({ project: _, ...r }) => r),
  };
}

function revisionsPage({ engine: { db }, s }: Scoped, branch: string, o: Paging) {
  const read = (n: number) => revisions(db, s, branch, { limit: n, after: o.after });
  return readPage(o.limit, read, (r) => r.rev);
}
