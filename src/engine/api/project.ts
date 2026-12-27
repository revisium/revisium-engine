// The API of project `s`: one line per method, each a feature's call. Every branch name, revision id and job id resolves
// inside it (point, lockDraft, jobs/control.ts). Every method is guarded (calls `guard`): `name` is the project the
// host's hook sees; `admin`: the root's own methods (api/admin.ts). Plugins add public methods through `api`.
import type {
  ApplyOptions,
  At,
  Batch,
  Built,
  CommitOptions,
  CompareOptions,
  DefinitionArgs,
  Expect,
  FindOptions,
  HistoryOptions,
  HostOption,
  JobsOptions,
  MergeOptions,
  Op,
  Paging,
  Path,
  PutExpect,
  Project,
  Query,
  Row,
  RowSet,
  SchemaPatch,
  SaveOptions,
  SearchOptions,
  Select,
  Wait,
} from '../foundation/types/types.ts';
import type { Ctx } from '../runtime/plugin-host/index.ts';
import { type Scope, snapshot } from '../foundation/db/index.ts';
import { guard, pending } from '../versioning/calls/index.ts';
import { VALUE_FIELDS, checked, type Count } from '../data/reads/store/query.ts';
import { count, get, list, query, searchAt } from '../data/reads/rows.ts';
import { findAt } from '../data/reads/find.ts';
import { merge } from '../operations/merge/index.ts';
import { compare, diff, historyAt } from '../operations/changes/index.ts';
import { retention } from '../operations/retention/index.ts';
import {
  addToChangeSet,
  changeSetsOf,
  commit,
  createChangeSet,
  draft,
  dropChangeSet,
  fork,
  publishChangeSet,
  removeFromChangeSet,
  revert,
} from '../operations/drafts/index.ts';
import { branches, revisionOf, revisions } from '../versioning/branches/index.ts';
import { readPage } from '../foundation/kit/page.ts';
import {
  createDefinition,
  createTable,
  defId,
  definitionAt,
  definitionsAt,
  deleteDefinition,
  moveTable,
  schemaAt,
  tableOnly,
  tablesAt,
} from '../data/tables/index.ts';
import { ensureIndex, indexesOf } from '../data/indexes/index.ts';
import { migrating, upgrade } from '../operations/migrations/index.ts';
import { exported, packaged } from '../operations/packages/index.ts';
import { batch, copyRow, moveIn, one, writeRows } from '../data/rows/authored.ts';
import { many } from '../data/rows/many.ts';
import type { Core } from './context.ts';

export const DEFAULT: Scope = { project: 1 }; // init makes project `default` first

// The document of a builder object or a read (`{ schema }`), or the document itself (types.ts `Built`).
const documentOf = (x: object | Built): object => ('schema' in x ? (x.schema as object) : x);
// A whole document saved (setSchema, setDefinition) as written, as a builder object or as read; `expect` from the options,
// else the version a builder's edit was made from (`s.edit`).
const expectOf = (x: object | Built) => ('schema' in x ? x.expect : undefined);
const saveDocument = (core: Core, s: Scope, branch: string, name: string, x: object | Built, o: SaveOptions = {}) =>
  migrating(
    core,
    s,
    { branch, op: 'setSchema', args: { name, document: documentOf(x) } },
    { ...o, expect: o.expect ?? expectOf(x) },
  );
// (name, document, opts?) or ({ name, schema, expect? }, opts?) as [name, document, opts].
function named<O>(a: DefinitionArgs<O>): [string, object | Built, O | undefined] {
  if (typeof a[0] === 'string') return [a[0], a[1] as object, a[2]];
  return [a[0].name, a[0], a[1] as O | undefined];
}

function revisionsPage({ db }: Core, s: Scope, branch: string, o: Paging = {}) {
  const read = (n: number) => revisions(db, s, branch, { limit: n, after: o.after });
  return readPage(o.limit, read, (r) => r.rev);
}

export function scoped(core: Core, s: Scope, projectName: string, admin = {}) {
  const { db, work } = core;
  const own = { engine: core, s, project: projectName }; // the project the Draft and package operations act in
  const engine = {
    branches: (o: { deleted?: boolean } = {}) => branches(db, s, o.deleted),
    fork: (name: string, from: At) => fork(own, name, from),
    commit: (branch: string, o?: CommitOptions) => commit(own, branch, o),
    revert: (branch: string, o?: { select?: Select[] } & Wait) => revert(own, branch, o),
    // Not into a branch with an unfinished job, nor from a Draft with one (its values may be stale): merge.ts.
    merge: (branch: string, from: At, o: MergeOptions = {}) => merge(core, s, { branch, from }, o),
    draft: (branch: string) => draft(own, branch),
    diff: (from: At, to: At, o?: { summary?: boolean }) => diff(db, s, { from, to }, o),
    compare: (from: At, to: At, o?: CompareOptions) => compare(core, s, { from, to }, o),
    history: (at: At, name: string, o?: HistoryOptions) => historyAt(db, s, { at, table: name }, o),
    revisions: (branch: string, o?: Paging) => revisionsPage(core, s, branch, o),
    revision: (rev: string) => revisionOf(db, rev, s).then(({ project: _, ...r }) => r),

    createTable: (branch: string, name: string, schema: object | Built) =>
      createTable(core, s, { branch, name, schema: documentOf(schema) }),
    renameTable: (branch: string, name: string, to: string, o?: Expect) => moveTable(core, s, { branch, name, to }, o),
    deleteTable: (branch: string, name: string, o?: Expect) => moveTable(core, s, { branch, name, to: null }, o),
    tables: (at: At, o?: HostOption) => tablesAt(db, s, at, o),
    schema: (at: At, name: string, o: { bundle?: boolean } = {}) => schemaAt(own, at, name, Boolean(o.bundle)),

    // A migration is a job (operations/migrations); a dry one is the same job, its rows dropped at the end.
    migrate: (branch: string, ops: Op[], o?: SaveOptions) =>
      migrating(core, s, { branch, op: 'migrate', args: { ops } }, o),
    // Schema as a document (operations/migrations/front/): ops derived from the Draft's schema; a save continues the Draft's migration.
    setSchema: (branch: string, name: string, document: object | Built, o?: SaveOptions) =>
      saveDocument(core, s, branch, tableOnly(name), document, o),
    patchSchema: (branch: string, name: string, patch: SchemaPatch[], o?: SaveOptions) =>
      migrating(core, s, { branch, op: 'patchSchema', args: { name: tableOnly(name), patch } }, o),
    // A definition's document: the same saves on its catalog row (`project:<name>`; a built-in's is refused there).
    setDefinition: (branch: string, ...a: DefinitionArgs<SaveOptions>) => {
      const [name, document, o] = named(a);
      return saveDocument(core, s, branch, defId(name), document, o);
    },
    patchDefinition: (branch: string, name: string, patch: SchemaPatch[], o?: SaveOptions) =>
      migrating(core, s, { branch, op: 'patchSchema', args: { name: defId(name), patch } }, o),
    jobs: (branch: string, o?: JobsOptions) => work.list(s, branch, o),
    job: (id: string) => work.one(s, id),
    waitJob: (id: string) => work.wait(s, id),
    cancelJob: (id: string) => work.cancel(s, id),

    createDefinition: (branch: string, ...a: DefinitionArgs<never>) => {
      const [name, schema] = named(a);
      return createDefinition(core, s, { branch, name, schema: documentOf(schema) });
    },
    deleteDefinition: (branch: string, name: string, o?: Expect) => deleteDefinition(core, s, { branch, name }, o),
    upgrade: (branch: string, o?: Wait) => upgrade(core, s, branch, o),
    definition: (at: At, name: string) => definitionAt(core, s, at, name),
    definitions: (at: At) => definitionsAt(core, s, at),

    createChangeSet: (branch: string, name: string) => createChangeSet(own, branch, name),
    addToChangeSet: (branch: string, name: string, select: Select[]) => addToChangeSet(own, branch, name, select),
    removeFromChangeSet: (branch: string, name: string, select: Select[]) =>
      removeFromChangeSet(own, branch, name, select),
    changeSets: (branch: string) => changeSetsOf(own, branch),
    publishChangeSet: (branch: string, name: string, o?: { message?: string }) =>
      publishChangeSet(own, branch, name, o),
    dropChangeSet: (branch: string, name: string, o?: { revert?: boolean }) => dropChangeSet(own, branch, name, o),

    put: (branch: string, name: string, id: string, data: unknown, o: PutExpect = {}) =>
      writeRows(core, s, branch, 'put', name, [{ id, data, ...o }]).then(one),
    putMany: (branch: string, name: string, rows: (Row & PutExpect)[]) =>
      writeRows(core, s, branch, 'putMany', name, rows),
    rename: (branch: string, name: string, id: string, to: string, o?: Expect) =>
      moveIn(core, s, branch, name, id, to, o),
    remove: (branch: string, name: string, id: string, o?: Expect) => moveIn(core, s, branch, name, id, null, o),
    // The row API (rows.ts): a JSON Patch = a put of the patched row; many rows by ids or a filter; a copy; a batch.
    patch: (branch: string, name: string, id: string, patch: SchemaPatch[], o: Expect = {}) =>
      many(core, s, branch, 'patch', name, { ids: [id] }, { patch }, o),
    patchMany: (branch: string, name: string, rows: RowSet, patch: SchemaPatch[], o?: Wait) =>
      many(core, s, branch, 'patchMany', name, checked(rows), { patch }, o),
    removeMany: (branch: string, name: string, rows: RowSet, o?: Wait) =>
      many(core, s, branch, 'removeMany', name, checked(rows), { remove: true }, o),
    copy: (branch: string, name: string, id: string, to: string, o?: Expect) =>
      copyRow(core, s, branch, name, id, to, o),
    batch: (branch: string, changes: Batch) => batch(core, s, branch, changes),

    // Reads show every reference by the id its row has at that point (features/read/rows.ts).
    get: (at: At, name: string, id: string) => get(core, s, at, name, id),
    list: (at: At, name: string, o?: Paging) => list(core, s, at, name, o),
    query: (at: At, name: string, q: Query = {}) => query(core, s, at, name, checked(q)),
    count: (at: At, name: string, o: Count & Pick<Query, 'where'> = {}) => count(core, s, at, name, checked(o)),
    search: (at: At, text: string, o: SearchOptions = {}) => searchAt(core, s, at, text, o),
    find: (at: At, definition: string, o?: FindOptions) =>
      findAt(core, s, at, definition, o && checked(o, VALUE_FIELDS)),

    // One committed revision as a folder (packages export/); a package into a Draft (packages import/), as a job.
    export: (at: At, dir: string, o?: { filesUrl?: string }) => exported(own, at, dir, o),
    import: (branch: string, dir: string, digest: string, o: Wait = {}) =>
      packaged(own, branch, { dir, digest, exact: true }, o),
    apply: (branch: string, dir: string, digest: string, { wait, ...o }: ApplyOptions = {}) =>
      packaged(own, branch, { dir, digest, ...o }, { wait }),

    ensureIndex: async (name: string, path: Path, kind: 'sort' | 'search' = 'sort') => {
      await ensureIndex(core, s, { table: name, path, kind });
      return { done: true };
    },
    indexes: (at: At, name: string) => indexesOf(core, s, at, name),
  };

  // Plugins add public methods (e.g. a keyword's own queries) through `api`, once per handle: bound to its project.
  const read = <T>(at: At, fn: (ctx: Ctx) => Promise<T>) => snapshot(db, s, at, (q, p) => fn(core.ctxOf(q, p)));
  const write = <T extends object>(branch: string, fn: (ctx: Ctx) => Promise<T>, exclusive?: boolean) => {
    const change = async (ctx: Ctx) => ({ ...(await fn(ctx)), ...pending() });
    if (exclusive) {
      return core.inDraftExclusively(s, branch, 'plugin', change);
    }
    return core.inDraft(s, branch, 'plugin', change);
  };
  const base = { read, write, project: projectName, ...core.outside(s) };
  // The recorder's `audit` member: its project one, on the root its engine one.
  const audit = core.rec?.api(base);
  const audited = audit ? { audit: 'projects' in admin ? audit.engine : audit.project } : {};
  return guard(
    Object.assign(engine, retention(db, work, s), ...core.plugins.map((p) => p.api?.(base) ?? {}), admin, audited), // the root's own win
    { project: s.project, name: projectName, upkeep: core.upkeep, rec: core.rec },
    core.admit,
  ) as Project & typeof admin;
}
