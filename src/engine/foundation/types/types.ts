// Public types of the engine and its one EngineError: the package root exports them (index.ts); black-box scripts import
// nothing else.
import type { OrderByConditions, WhereConditionsTyped } from '@revisium/prisma-pg-json';
import { FIRST_N } from './limits.ts';
// An engine build exports `create(databaseUrl, plugins?, options?)` (api/create.ts): an `Engine` whose handles hold the
// public methods of the plugins and the `audit` option it was given; the root also their root methods.

export type At = { branch: string; at: 'draft' | 'head' } | { rev: string };
export type Row = { id: string; data: unknown; version?: string; note?: object }; // version: set by every read; note: side values (a formula that could not be recomputed)
// A row as get, list, query and search return it: also when it was first written and when its data last changed (UTC ISO).
export type ReadRow = Row & { version: string } & RowTimes;
export type RowTimes = { createdAt: string; updatedAt: string };
// Paging, the same for every paged read: options `after` (the `next` of the page before) and `limit` (default 100); a page
// `{ items, next? }`, `next` absent on the last page. Only a query keeps its own `take` and `after` (Query).
export type Paging<A = string> = { after?: A; limit?: number };
export type Page<T> = { items: T[]; next?: string };
export type Expect = { expect?: string }; // a version from get/list; differs = 'conflict'
// A row put's expect: also `null`, create only (the row exists = 'exists').
export type PutExpect = { expect?: string | null };
// `host:` tables (the host's own, e.g. its views) are left out of `tables` and of a `search` without `tables` unless asked.
export type HostOption = { host?: boolean };
export type Change = {
  table: string; // table name at `to` (at `from` when removed)
  id?: string; // row id at `to` (at `from` when removed); absent = the table itself
  kind: 'added' | 'removed' | 'changed';
  renamedFrom?: string;
  modified: boolean; // data (or schema, for a table) differs
};
// diff with `summary`: counts by kind of the rows it lists, per table (`table`: the table's own change; `replaced`: one
// table of that name went, another came) and in total.
export type DiffCounts = { added: number; removed: number; changed: number };
export type DiffSummary = {
  total: DiffCounts;
  tables: Record<string, DiffCounts & { table?: Change['kind'] | 'replaced' }>;
};
// compare: a row (or a table: `table` only) that differs, with its points. A point: a place whose stored value differs
// (path segments, an array index is one; absent = no `before`/`after` member), shown as read at each side; origin: why
// it changed (forward reads only; else 'unknown'). Table entries carry the migration steps between the points
// (`steps`) or `diverged`, and their schema's points. Write order (revision, table, row; removals after). A page holds up
// to `limit` entries and may be short, even empty, while `next` is present.
export type CompareOptions = Paging & { tables?: string[] };
export type Origin = 'authored' | 'formula' | 'migration' | 'removal' | 'unknown';
export type FieldChange = { path: Path; before?: unknown; after?: unknown; origin?: Origin };
export type RowChange = {
  table: string;
  id?: string;
  kind: 'added' | 'removed' | 'changed';
  renamedFrom?: string;
  fields: FieldChange[];
  note?: { before: unknown; after: unknown };
  steps?: LogEntry[];
  diverged?: true;
};
// search: rows whose string and number values hold all the words (whole words, any case), by table name then id.
export type SearchOptions = Paging & HostOption & { tables?: string[] };
export type Hit = ReadRow & { table: string }; // a row as `get` reads it (its note too)
// find: every value of a definition at every place a table uses it (also through other definitions, every array item on
// its own), as `get` reads it, by table name, row id, then path. where: the query language with the value as `data`.
export type FindOptions = Paging & { tables?: string[]; where?: Query['where'] };
export type Found = { table: string; id: string; version: string; path: Path; value: unknown } & RowTimes; // the row's times
// A query in the language of @revisium/prisma-pg-json over the fields `data` (the row, JSON), `id`, `createdAt` and
// `updatedAt` (strings). orderBy: { data: { path, direction?, type? } } (type defaults from the table schema), { id: 'asc' },
// { createdAt: 'desc' }; ties go by id. after: the `next` of the page before (the id of its last row). take: default 100.
type Fields = { id: 'string'; data: 'json'; createdAt: 'string'; updatedAt: 'string' };
export type Query = {
  where?: WhereConditionsTyped<Fields>;
  orderBy?: OrderByConditions<Fields> | OrderByConditions<Fields>[];
  take?: number;
  after?: string;
};
export type Path = string[];
// An op changes a table, or a definition (path inside it) and with it every table and place that uses it.
export type Op = ({ table: string; definition?: undefined } | { definition: string; table?: undefined }) &
  (
    | { op: 'add'; path: Path; schema: object; default?: unknown } // default: the empty value of `schema`
    | { op: 'remove'; path: Path }
    | { op: 'move'; path: Path; to: Path }
    | { op: 'cast'; path: Path; to: 'number' | 'string'; else?: unknown }
  ) & { id?: string } & Repeat; // else: lenient (a value that cannot convert becomes it); id: x-id of the node (set by the engine)
// An op inside a recursion (definitions.ts `places`): below path[0, under) it repeats at every step, at any depth.
export type Repeat = { under?: number; every?: Path[] };
// Anything else (nullable, constraints, enum, union arms, order) is a document save (setSchema, patchSchema).
// A step of a table's (or definition's) migration log: row ops as the rows took them, ids of their nodes, references
// converted (encode: names -> rows of table uid `target`; decode: back to names), `derived`: a node became (on) or stopped
// being (off, `was` = its keyword) computed. `g`: opaque step id, the same on every table of one step. `loss`: rows whose
// pending values the step erased with consent.
type Bare<O> = O extends unknown ? Omit<O, 'table' | 'definition'> : never;
export type LogOp =
  | Bare<Op>
  | ({ op: 'encode'; id?: string; path: Path; target: string } & Repeat)
  | ({ op: 'decode'; id?: string; path: Path } & Repeat)
  | ({ op: 'derived'; id: string; path: Path; on: boolean; was?: unknown } & Repeat);
export type LogEntry = { g: string; ops: LogOp[]; loss?: number };
// Options of a schema save: `cast: 'lenient'` = a value a cast cannot convert becomes the node's default (else the empty
// value of the new type); `allowLoss: true` = consent to erase pending values (else `data_loss`); `dry: true` = the preview
// (`result`), nothing written (it takes `cast`, and reports `loss[i]` instead of refusing).
export type Cast = { cast?: 'lenient' };
export type SaveOptions = Wait & Cast & Dry & Expect & { allowLoss?: boolean }; // expect: the document's version as read
export type SchemaSave = Promise<Operation<MigrateResult>>; // what a save returns (its report as `result`)
// A save's report, the same for a dry and a real run: new schemas (as written) of every table and definition it changes, the ops it
// runs (a document's: derived), rows each op changes (index = op), rows that would refuse it (exact; cast_failed or
// invalid_data).
export type MigrateResult = {
  schemas: Record<string, object>;
  ops: Op[];
  changed: number[];
  failing: Select[];
  loss?: number[];
}; // loss[i]: pending rows op i erases
// One RFC 6902 operation on a schema document (pointers into the schema: '/properties/price/type').
export type SchemaPatch = { op: 'add' | 'remove' | 'replace' | 'move'; path: string; from?: string; value?: unknown };
export type Backlink = { table: string; id: string; path: Path }; // path: the field ('*' = every item; a pair's ends 'row')
export type BacklinkCount = { table: string; path: Path; rows: number }; // rows: up to `upTo + 1`
export type LinkFrom = { path: Path; table: string; id: string }; // one occurrence: its concrete path, target
// Part of a Draft: a table (its schema change and all its row changes), a row, or an object field of a
// row (an array is one unit). Ids and table names match the Draft or the Head.
export type Select = { table: string; id?: string; path?: Path };
// Merge options: `select` takes only part of the source's changes (cherry-pick); `resolve` decides conflicts
// of a table, a row (id) or a field (path, and every conflict below it): keep the target's value or take the source's.
// A change set: a named selection of Draft changes (selections as for a partial commit, names as in the Draft)
// and the changes (as in `diff` Head -> Draft) its publication would make.
export type ChangeSetInfo = { name: string; select: Select[]; changes: Change[] };
// History (newest first, along the lineage of `at`): one entry per version of a row, or per change of a table.
// kind absent = a table history entry for a revision where only rows of the table changed (`rowCounts: true`).
// The subject as a selection: a row's id (the table as named at `at`), or the table's name, as of that version (the
// last one for a removal).
export type HistoryEntry = Select & {
  rev: string | null; // the revision; null for the Draft (draft: true)
  draft: boolean;
  branch: string; // the branch that wrote it
  committedAt: string | null; // ISO; null for the Draft
  kind?: 'added' | 'changed' | 'removed';
  renamedFrom?: string;
  changedFields?: Path[]; // `fields: true`, kind changed: paths that differ (['a'], ['a', 'b']; an array is one value)
  rows?: number; // table history with `rowCounts: true`: row versions of the table written in that revision
  log?: LogEntry[]; // table history: the migration steps new in that version, in order
};
export type HistoryOptions = Paging & { id?: string; fields?: boolean; rowCounts?: boolean }; // id: a row's history, else the table's
// parent: previous (kept) revision, the fork point for the first; pin: its label; along: what a partial commit took along
export type Revision = {
  rev: string;
  committedAt: string;
  parent: string | null;
  pin?: string;
  message?: string;
  along?: Select[];
};
// revision(rev): a revision with its branch, the next kept revision of that branch and the live branches forked at it.
export type RevisionInfo = Revision & { branch: string; next?: string; forks: string[] };
// A retention policy: a revision stays when any rule keeps it; counts positive; keepWithin '36h' | '30d' from the
// branch's newest revision; the bucket rules keep the newest revision of each of the last N periods that have one (UTC, weeks from Monday).
export type Retention = {
  keepLast?: number;
  keepFirst?: number;
  keepWithin?: string;
  keepHourly?: number;
  keepDaily?: number;
  keepWeekly?: number;
  keepMonthly?: number;
  keepYearly?: number;
};
// A revision with the reasons it stays (head, pin:<label>, fork:<branch>, merge:<branch>, after, last, first, within, hourly … yearly); none = it would go.
export type Retained = { rev: string; committedAt: string; keep: string[] };
// a one-off policy; before: a revision of the branch, everything below it not protected goes; dry: every revision with
// the reasons it stays (`result`: Retained[]); a run's result: the revisions it removed, oldest first
export type SquashOptions = Wait & Dry & { policy?: Retention; before?: string };
export type SquashResult = { removed: string[] };
export type Resolution = Select & { take: 'ours' | 'theirs' }; // a conflict decided: the target's value or the source's
export type MergeOptions = { select?: Select[]; resolve?: Resolution[]; allowLoss?: boolean }; // allowLoss: consent to erase pending target values
// What a write returns, one shape per class. `pending`: the side-effect jobs it started (an index build, a recompute):
// never waited for; `waitJob` them when their effect is needed.
export type Pending = { pending?: string[] };
export type Written = { version: string } & Pending; // a row write: the version it left (of the removal, for remove)
export type WrittenRows = { items: { table?: string; id: string; version: string }[] } & Pending; // putMany, batch (with table): the puts
export type DraftWritten = { draft: string } & Pending; // a write of the Draft as a whole: its version after it (for expectDraft)
// A heavy call runs as a job (`job`; absent when it finished in the call). `wait: false` returns at once (`done` false);
// by default the call waits for the job's end and returns `done` with its `result`. `waitJob(job)` gives the same.
export type Wait = { wait?: boolean };
export type Dry = { dry?: boolean }; // run without writing: the same call's result, nothing kept
export type Operation<R = unknown> = { job?: string; done: boolean; result?: R } & Pending;
// A schema given as the document itself or as an object holding it in `schema` (the schema builder's table, definition or
// edit, a read): a document's root never has a `schema` member (not a keyword of the dialect: refused as unknown). `expect`:
// the version the edit was made from (`s.edit`), as the option; the option wins.
export type Built = { schema: object } & Expect;
export type Named = Built & { name: string };
// A table's or definition's document as read: what its save takes, with the version an `expect` compares (the catalog row's
// own: a change of a definition the document uses leaves it). A definition by its bare name, a built-in as `builtin:<name>`.
export type SchemaInfo = { name: string; schema: object; version: string };
export type DefinitionArgs<O> = [name: string, document: object, opts?: O] | [definition: Named, opts?: O];
// Rows of a table for patchMany / removeMany: an id list (at most 2,000; an id no row holds is not_found), or a filter
// as in a query ({} = every row).
export type RowSet = { ids: string[] } | { where?: Query['where'] };
export type Many = { rows: number }; // patchMany's and removeMany's result: the rows written (changed or removed)
// Rows of several tables as one unit: puts and removals (each with an optional expected version); at most 2,000 rows.
export type Batch = { table: string; put?: (Row & PutExpect)[]; remove?: ({ id: string } & Expect)[] }[];
// An index of a table at a point: an `x-indexes` entry or the index of a reference field nobody declared (`implicit`).
// `fields`: paths in the list form ("*" = array items; a row's time as a path of its name, ["createdAt"]); the search
// entry has none. building: its `index` job (`job`) has not built it yet; failed: that job failed.
type IndexState = { state: 'ready' | 'building' | 'failed'; job?: string };
export type IndexInfo = IndexState & ({ kind: 'search' } | { fields: string[][]; implicit?: true });
// apply's options: `rowsOf` absent = rows of every package table, a list = rows of those tables only ([] = schemas only);
// `mirror` also removes what only the target has (a whole package only); `dry` runs to the switch and keeps nothing.
export type ApplyOptions = Wait & Cast & Dry & { rowsOf?: string[]; mirror?: boolean };
// What an apply did: per table and definition how it matched and the schema steps; per table the rows, counted as `diff` shows them.
export type ApplyResult = {
  catalog: {
    name: string;
    change: 'none' | 'changed' | 'added' | 'removed';
    by?: 'uid' | 'name';
    renamedFrom?: string;
    ops: LogOp[];
  }[];
  rows: Record<string, { lines: number; added: number; adopted: number; changed: number; removed: number }>;
};
type RowJobKind = 'patchMany' | 'removeMany' | 'recompute'; // jobs that change rows, not schemas
// A job as an operation (`job` its id, `done` once it ended; `result` when done), with its progress.
// jobs' options: `finished` lists the finished jobs (a branch keeps its last 100) instead of the unfinished ones.
export type JobsOptions = Paging & { finished?: boolean };
export type JobInfo = Operation & {
  job: string;
  // the method that started it (setSchema, patchSchema and setDefinition: migrate; a big write's recompute: recompute)
  kind: 'migrate' | 'upgrade' | RowJobKind | 'revert' | 'index' | 'import' | 'apply' | 'squash' | 'purge';
  dry: boolean;
  state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  phase?: 'start' | 'scan' | 'sweep' | 'clean' | 'step'; // while running, its internal step (for display; `sweep`: switched)
  tables: string[]; // tables it rewrites, or (derive) leaves stale until it switches
  progress: {
    pass: string; // `k of n` while it scans
    scanned: number;
    applied: number;
    dirty: number; // rows read, rows written, rows written meanwhile to replay
    total: number;
    eta?: number; // rows it expects to read (an estimate, never below scanned); seconds left while it runs
  };
  error?: { code: ErrorCode; message: string; subjects: Select[] };
  // while it is retried after failed tries: how many failed in a row and the last one's error (a step kind, a sweep and a
  // cleanup are retried without end; every other job fails after 3 tries)
  retry?: { count: number; error: { code: ErrorCode; message: string; subjects: Select[] } };
};

// Every refusal is an EngineError with a stable code, one per situation, chosen by what the caller does next (only a
// `conflict` is retried as it is, after a re-read). `subjects` names what it refers to (first 10): rows, tables (no id),
// definitions (`project:<name>`), fields (`path`), branches (`#branches`); for in_use, the users; for
// incomplete_selection, the selections to add.
export type ErrorCode =
  | 'not_found' // branch, revision, table, row, job or change set does not exist
  | 'conflict' // concurrency only: an expected version (expect, expectDraft) differs, a request id was used for another call
  | 'exists' // a name or id is taken (also a file key, a row in another change set); an id given twice in one write
  | 'in_use' // a removal of something others use: a definition, a linked table or row, a field an index or formula reads, a branch with branches below
  | 'invalid_state' // the target is not in the state the call needs (import into content, purge of a live branch, delete main, ...)
  | 'too_large' // over a cap; the message names it
  | 'invalid_data' // data does not match the table schema
  | 'migration_pending' // the Draft holds a migration
  | 'upgrade_required' // rows of a table using a built-in older than the engine's are written only after `upgrade`; a merge across built-in versions
  | 'cast_failed' // a migration cast cannot convert some rows
  | 'dangling_ref' // a reference to nothing: a row, table, field or definition that does not exist
  | 'scan_refused' // a query on a big table that no ready index serves
  | 'incomplete_selection' // a partial commit/revert would break a state; `rows` = what to select too
  | 'merge_conflict' // a merge meets a row (or field, or table) changed on both sides; `rows` = the conflicts
  | 'upload_pending' // a commit would publish a file that is not uploaded yet; `rows` = those rows
  | 'job_pending' // the branch has an unfinished job this operation must not cross
  | 'stale' // a recompute the Draft owes did not finish (rows lists the tables): write the source again (a recompute that succeeds) or revert
  | 'cancelled' // the job waited for was cancelled
  | 'unsupported' // a form the engine never supports, in any state
  | 'data_loss' // a schema step would erase pending values (rows): pass `allowLoss: true` to consent
  | 'forbidden' // the host's admission hook refused the call (create option `admit`)
  | 'no_changes' // a commit (full, partial or a change set) of nothing: the Draft, or the selection, equals Head
  | 'internal'; // a job failed on an error that is not a refusal (`job().error.code` only)
// A refusal: its code, a message, and the first FIRST_N of what it names (the one place the subjects are capped).
export class EngineError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public subjects: Select[] = [],
  ) {
    super(message);
    this.subjects = subjects.slice(0, FIRST_N);
  }
}

// A new project's first Draft: definitions as `definitions()` lists them (built-ins skipped: the project has the engine's).
export type Seed = { definitions?: Named[]; tables?: Record<string, object> };
// A new project: its seed and the name of its first branch (default "main"), the one without a fork point, which only
// the project's delete removes.
export type NewProject = Seed & { root?: string };
// head: last revision; forkedFrom: the revision it started from
export type BranchInfo = { name: string; head: string | null; forkedFrom: string | null; deletedAt?: string };
export type ProjectInfo = { name: string; deletedAt?: string };
// A commit's options: `select` commits only that part of the Draft (a partial commit); `message` (at most 2,048 bytes) is
// kept with the revision. The committer is the call's `actor` (`with`), for the audit module.
export type CommitOptions = { select?: Select[]; message?: string } & Dry; // dry: refused or returned as kept, nothing kept

// One project: its branches and everything they hold. Names and ids of another project are not found here. `A`: the
// public methods of the engine's plugins (`create` types them), on every handle.
export type Project<A = unknown> = ProjectBase<A> & A;
export interface ProjectBase<A = unknown> {
  with(call: Call): Project<A>; // this handle bound to a call context
  draft(branch: string): Promise<DraftInfo>; // the Draft's version (for expectDraft) and whether it has net changes
  // branches and revisions
  branches(opts?: { deleted?: boolean }): Promise<BranchInfo[]>; // live (or deleted) ones, by name
  fork(name: string, from: At): Promise<BranchInfo>; // from Head or a revision
  commit(branch: string, opts?: CommitOptions): Promise<Revision>; // Draft (or the selected part) → the new revision
  revert(branch: string, opts?: { select?: Select[] } & Wait): Promise<Operation>; // Draft (or the selected part) → Head; a whole revert is a job
  diff(from: At, to: At): Promise<Change[]>; // the quick summary: rows and tables that differ, unpaged
  diff(from: At, to: At, opts: { summary: true }): Promise<DiffSummary>; // their counts only
  compare(from: At, to: At, opts?: CompareOptions): Promise<Page<RowChange>>; // the review: field level, paged; a page may be short while `next` is present
  search(at: At, text: string, opts?: SearchOptions): Promise<Page<Hit>>; // all words, every table
  find(at: At, definition: string, opts?: FindOptions): Promise<Page<Found>>; // its values in every table
  history(at: At, table: string, opts?: HistoryOptions): Promise<Page<HistoryEntry>>; // a row (by identity), or the table
  revisions(branch: string, opts?: Paging): Promise<Page<Revision>>; // committed, newest first
  revision(rev: string): Promise<RevisionInfo>; // one by id; not_found: squashed away, or another project's
  merge(branch: string, from: At, opts?: MergeOptions): Promise<Operation<{ changes: number }>>; // changes of `from` since the common revision → Draft of branch (changes: rows and tables written)
  // tables (schema = JSON Schema of a row; link fields: { "$ref": "builtin:Link", "x-with": { "to": "<table>" } };
  // formula fields: { "$ref": "builtin:Formula", "x-with": { "result": { "type": "number" }, "expression": "price * qty" } };
  // file fields: { "$ref": "builtin:File" };
  // system fields: { "$ref": "builtin:createdAt" | "builtin:updatedAt" | "builtin:id" | "builtin:version" }; definitions: { "$ref": "project:<name>" })
  createTable(branch: string, table: string, schema: object | Built): Promise<DraftWritten>;
  renameTable(branch: string, table: string, to: string, opts?: Expect): Promise<DraftWritten>; // expect: the schema's version
  deleteTable(branch: string, table: string, opts?: Expect): Promise<DraftWritten>;
  tables(at: At, opts?: HostOption): Promise<string[]>;
  schema(at: At, table: string, opts?: { bundle?: boolean }): Promise<SchemaInfo>; // bundle: with every definition it reaches, for a plain validator
  // A schema change is an operation (one migration per Draft; `dry`: its preview as the result).
  migrate(branch: string, ops: Op[], opts?: SaveOptions): SchemaSave;
  // schema as a document of a table (a definition's: the methods below): the whole edited schema, or a JSON Patch to the
  // Draft's; the engine derives the migration by node identity (`x-id`); saves in one Draft make one migration
  setSchema(branch: string, table: string, document: object | Built, opts?: SaveOptions): SchemaSave;
  patchSchema(branch: string, table: string, patch: SchemaPatch[], opts?: SaveOptions): SchemaSave;
  // shared definitions, by bare name: a schema uses one by { "$ref": "project:<name>" }; versioned like tables
  createDefinition(branch: string, ...definition: DefinitionArgs<never>): Promise<DraftWritten>; // (name, schema) or ({ name, schema })
  // the whole document of a definition, or a JSON Patch to it: every table and place using it follows
  setDefinition(branch: string, ...a: DefinitionArgs<SaveOptions>): SchemaSave;
  patchDefinition(branch: string, name: string, patch: SchemaPatch[], opts?: SaveOptions): SchemaSave;
  deleteDefinition(branch: string, name: string, opts?: Expect): Promise<DraftWritten>; // refused (in_use) while a table or definition uses it
  upgrade(branch: string, opts?: Wait): SchemaSave; // built-ins of the Draft to the engine's versions: one migration of those that changed (no `job`: none did)
  definition(at: At, name: string): Promise<SchemaInfo>; // a project definition by bare name, a built-in by `builtin:<name>`
  definitions(at: At): Promise<SchemaInfo[]>; // project definitions and built-ins, by catalog id
  // change sets: named selections of Draft changes, filled over time, published or dropped as one
  createChangeSet(branch: string, name: string): Promise<DraftWritten>;
  addToChangeSet(branch: string, name: string, select: Select[]): Promise<DraftWritten>; // exists: a row already in another set
  removeFromChangeSet(branch: string, name: string, select: Select[]): Promise<DraftWritten>;
  changeSets(branch: string): Promise<ChangeSetInfo[]>; // the sets of its Draft, by name
  publishChangeSet(branch: string, name: string, opts?: { message?: string }): Promise<Revision>; // = commit(branch, { select: its selection }); the set ends
  dropChangeSet(branch: string, name: string, opts?: { revert?: boolean }): Promise<DraftWritten>; // revert: = revert(branch, { select: its selection }) first
  // rows: a write returns the version it left (and the recomputes it started, `pending`)
  put(branch: string, table: string, id: string, data: unknown, opts?: PutExpect): Promise<Written>;
  putMany(branch: string, table: string, rows: (Row & PutExpect)[]): Promise<WrittenRows>;
  rename(branch: string, table: string, id: string, to: string, opts?: Expect): Promise<Written>;
  remove(branch: string, table: string, id: string, opts?: Expect): Promise<Written>;
  // row API: RFC 6902 on a row's data (pointers as `get` shows it) = a put of the patched row; many rows at once
  // (up to 500 in the call, no `job`; more as a job); a copy under a new id; the number of rows matching a filter, exact;
  // several tables' puts and removals as one unit
  patch(branch: string, table: string, id: string, patch: SchemaPatch[], opts?: Expect): Promise<Written>;
  patchMany(branch: string, table: string, rows: RowSet, patch: SchemaPatch[], opts?: Wait): Promise<Operation<Many>>;
  removeMany(branch: string, table: string, rows: RowSet, opts?: Wait): Promise<Operation<Many>>;
  copy(branch: string, table: string, id: string, to: string, opts?: Expect): Promise<Written>; // expect: the source row's
  count(at: At, table: string, opts?: { where?: Query['where']; upTo?: number }): Promise<number>; // upTo: stops at upTo + 1 ("upTo+")
  batch(branch: string, changes: Batch): Promise<WrittenRows>;
  get(at: At, table: string, id: string): Promise<ReadRow | null>;
  list(at: At, table: string, opts?: Paging): Promise<Page<ReadRow>>; // by id
  query(at: At, table: string, q?: Query): Promise<Page<ReadRow>>;
  // export / import: a committed revision as a folder; returns the sha256 of its manifest (the
  // package's checksum). A Draft is unsupported. filesUrl prefixes a relative file url in files.ndjson.
  export(at: At, dir: string, opts?: { filesUrl?: string }): Promise<string>;
  // A package into the Draft of `branch`, as a job, checked against `digest` (what export returned): `import` takes an empty
  // project and keeps every date; `apply` takes a project with content whose Draft has no change.
  // Both leave uncommitted changes; apply's result is its report.
  import(branch: string, dir: string, digest: string, opts?: Wait): Promise<Operation>;
  apply(branch: string, dir: string, digest: string, opts?: ApplyOptions): Promise<Operation<ApplyResult>>;
  // An operator tool, not a schema change: an index of a table on every branch, outside the schema (path ['a', 'b']; search: []
  // = whole row), waited until built. Declare indexes in the schema (`x-indexes`) instead; this one is for a probe or an emergency.
  ensureIndex(table: string, path: Path, kind?: 'sort' | 'search'): Promise<Operation>;
  indexes(at: At, table: string): Promise<IndexInfo[]>; // `x-indexes` entries, then reference fields not declared (implicit)
  // jobs
  jobs(branch: string, opts?: JobsOptions): Promise<Page<JobInfo>>; // unfinished (or finished), oldest first
  job(id: string): Promise<JobInfo>;
  waitJob(id: string): Promise<JobInfo>; // done, with its result; failed throws its error; cancelled throws `cancelled`
  cancelJob(id: string): Promise<JobInfo>; // best effort: queued or running before its switch, cancelled (the Draft as it was); later it finishes; a kind never cancellable: unsupported
  // retention: soft delete, restore, purge; pins; squash by a policy or on demand; forgetting requests
  deleteBranch(branch: string, opts?: { cascade?: boolean }): Promise<void>;
  restoreBranch(branch: string, opts?: { cascade?: boolean }): Promise<BranchInfo>;
  purgeBranch(branch: string, opts?: { cascade?: boolean } & Wait): Promise<Operation>;
  pin(rev: string, label: string): Promise<void>;
  unpin(rev: string): Promise<void>;
  setRetention(policy: Retention | 'off' | null, opts?: { branch?: string }): Promise<void>; // of the project, or of one branch
  retention(branch: string): Promise<Retention | null>;
  squash(branch: string, opts: SquashOptions & { dry: true }): Promise<Operation<Retained[]>>;
  squash(branch: string, opts?: SquashOptions): Promise<Operation<SquashResult>>;
  forgetRequests(before: string): Promise<{ forgotten: number }>;
}

// The root without the host's lifecycle: project `default` plus the projects (what `engine.with(call)` returns). `R`: the
// root's own methods (`freed`, the `audit` settings); one with a name every handle has wins (the root's `usage`).
export type Admin<A = unknown, R = unknown> = AdminBase<A, R> & Rooted<A, R>;
type Rooted<A, R> = Omit<A, keyof R> & R;
export interface AdminBase<A = unknown, R = unknown> extends Omit<ProjectBase<A>, 'with'> {
  with(call: Call): Admin<A, R>;
  createProject(name: string, opts?: NewProject): Promise<ProjectInfo & Pending>; // with its first branch (`root`, default "main"), the seed uncommitted in its Draft; exists: name taken; a refused seed: no project
  projects(opts?: { deleted?: boolean }): Promise<ProjectInfo[]>; // live (or deleted) ones, by name
  revision(rev: string): Promise<RevisionInfo & { project: string }>; // one by id, in any live project
  project(name: string): Promise<Project<A>>; // a handle (bound to no call); not_found
  deleteProject(name: string): Promise<void>; // retention
  restoreProject(name: string): Promise<ProjectInfo>;
  purgeProject(name: string, opts?: Wait): Promise<Operation>;
}

// The engine. Its own Project methods act on project `default` (a compatibility wrapper).
export type Engine<A = unknown, R = unknown> = EngineBase<A, R> & Rooted<A, R>;
export interface EngineBase<A = unknown, R = unknown> extends AdminBase<A, R> {
  init(): Promise<void>; // the engine's tables made if missing, with project "default" (branch "main"); kept if there
  reset(): Promise<void>; // tests only: every table dropped and made again; voids every handle
  close(): Promise<void>;
}

// Requests and admission. `with(call)` returns the same handle bound to a call context; every method of it
// carries the context. request: an idempotency key (per project), a retry with it returns the stored result of the
// first success; expectDraft: a `draft()` version, a Draft change is refused (conflict) when the Draft moved since;
// actor: who calls, an id of 1–128 UTF-8 bytes (invalid_data otherwise), passed to the host's hook and to the audit
// module.
export type Call = { request?: string; expectDraft?: string; actor?: Actor };
export type Actor = { id: string };
export type DraftInfo = { version: string; changes: boolean }; // changes: the Draft differs from Head (net)
// The host's admission hook (create option `admit`): asked before every call of a handle; false = `forbidden`.
export type Hook = (call: {
  project: string;
  op: string;
  args: unknown[];
  actor?: Actor;
}) => boolean | Promise<boolean>;

// A plugin attaches to a schema keyword. The engine calls it inside the write transaction.
// Hooks (prepare, before, after, checkPartial, beforeCommit, project, api): contract/plugin.ts, docs/architecture/plugins.md.
export interface Plugin {
  keyword: string; // e.g. 'x-link'
  builtins?: Record<string, object>; // definitions it ships ('builtin:File' -> document), seeded into every new project
}
