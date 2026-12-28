import type { Call, DraftInfo } from './calls.ts';
import type {
  ChangeSetInfo,
  Change,
  CommitOptions,
  CompareOptions,
  DiffSummary,
  HistoryEntry,
  HistoryOptions,
  MergeOptions,
  RowChange,
} from './changes.ts';
import type { ApplyOptions, ApplyResult, JobInfo, JobsOptions } from './jobs.ts';
import type { FindOptions, Found, Hit, IndexInfo, Query, SearchOptions } from './reads.ts';
import type {
  BranchInfo,
  Retained,
  Retention,
  Revision,
  RevisionInfo,
  SquashOptions,
  SquashResult,
} from './revisions.ts';
import type { At, Expect, HostOption, Page, Paging, Path, PutExpect, ReadRow, Row, Select } from './rows.ts';
import type { Built, DefinitionArgs, Op, SaveOptions, SchemaInfo, SchemaPatch, SchemaSave } from './schemas.ts';
import type { Batch, DraftWritten, Many, Operation, RowSet, Wait, Written, WrittenRows } from './writes.ts';

export type Project<A = unknown> = ProjectBase<A> & A;

export interface ProjectBase<A = unknown> {
  with(call: Call): Project<A>;
  draft(branch: string): Promise<DraftInfo>;

  branches(opts?: { deleted?: boolean }): Promise<BranchInfo[]>;
  fork(name: string, from: At): Promise<BranchInfo>;
  commit(branch: string, opts?: CommitOptions): Promise<Revision>;
  revert(branch: string, opts?: { select?: Select[] } & Wait): Promise<Operation>;
  diff(from: At, to: At): Promise<Change[]>;
  diff(from: At, to: At, opts: { summary: true }): Promise<DiffSummary>;
  compare(from: At, to: At, opts?: CompareOptions): Promise<Page<RowChange>>;
  search(at: At, text: string, opts?: SearchOptions): Promise<Page<Hit>>;
  find(at: At, definition: string, opts?: FindOptions): Promise<Page<Found>>;
  history(at: At, table: string, opts?: HistoryOptions): Promise<Page<HistoryEntry>>;
  revisions(branch: string, opts?: Paging): Promise<Page<Revision>>;
  revision(rev: string): Promise<RevisionInfo>;
  merge(branch: string, from: At, opts?: MergeOptions): Promise<Operation<{ changes: number }>>;

  createTable(branch: string, table: string, schema: object | Built): Promise<DraftWritten>;
  renameTable(branch: string, table: string, to: string, opts?: Expect): Promise<DraftWritten>;
  deleteTable(branch: string, table: string, opts?: Expect): Promise<DraftWritten>;
  tables(at: At, opts?: HostOption): Promise<string[]>;
  schema(at: At, table: string, opts?: { bundle?: boolean }): Promise<SchemaInfo>;
  migrate(branch: string, ops: Op[], opts?: SaveOptions): SchemaSave;
  setSchema(branch: string, table: string, document: object | Built, opts?: SaveOptions): SchemaSave;
  patchSchema(branch: string, table: string, patch: SchemaPatch[], opts?: SaveOptions): SchemaSave;

  createDefinition(branch: string, ...definition: DefinitionArgs<never>): Promise<DraftWritten>;
  setDefinition(branch: string, ...a: DefinitionArgs<SaveOptions>): SchemaSave;
  patchDefinition(branch: string, name: string, patch: SchemaPatch[], opts?: SaveOptions): SchemaSave;
  deleteDefinition(branch: string, name: string, opts?: Expect): Promise<DraftWritten>;
  upgrade(branch: string, opts?: Wait): SchemaSave;
  definition(at: At, name: string): Promise<SchemaInfo>;
  definitions(at: At): Promise<SchemaInfo[]>;

  createChangeSet(branch: string, name: string): Promise<DraftWritten>;
  addToChangeSet(branch: string, name: string, select: Select[]): Promise<DraftWritten>;
  removeFromChangeSet(branch: string, name: string, select: Select[]): Promise<DraftWritten>;
  changeSets(branch: string): Promise<ChangeSetInfo[]>;
  publishChangeSet(branch: string, name: string, opts?: { message?: string }): Promise<Revision>;
  dropChangeSet(branch: string, name: string, opts?: { revert?: boolean }): Promise<DraftWritten>;

  put(branch: string, table: string, id: string, data: unknown, opts?: PutExpect): Promise<Written>;
  putMany(branch: string, table: string, rows: (Row & PutExpect)[]): Promise<WrittenRows>;
  rename(branch: string, table: string, id: string, to: string, opts?: Expect): Promise<Written>;
  remove(branch: string, table: string, id: string, opts?: Expect): Promise<Written>;
  patch(branch: string, table: string, id: string, patch: SchemaPatch[], opts?: Expect): Promise<Written>;
  patchMany(branch: string, table: string, rows: RowSet, patch: SchemaPatch[], opts?: Wait): Promise<Operation<Many>>;
  removeMany(branch: string, table: string, rows: RowSet, opts?: Wait): Promise<Operation<Many>>;
  copy(branch: string, table: string, id: string, to: string, opts?: Expect): Promise<Written>;
  count(at: At, table: string, opts?: { where?: Query['where']; upTo?: number }): Promise<number>;
  batch(branch: string, changes: Batch): Promise<WrittenRows>;
  get(at: At, table: string, id: string): Promise<ReadRow | null>;
  list(at: At, table: string, opts?: Paging): Promise<Page<ReadRow>>;
  query(at: At, table: string, q?: Query): Promise<Page<ReadRow>>;

  export(at: At, dir: string, opts?: { filesUrl?: string }): Promise<string>;
  import(branch: string, dir: string, digest: string, opts?: Wait): Promise<Operation>;
  apply(branch: string, dir: string, digest: string, opts?: ApplyOptions): Promise<Operation<ApplyResult>>;

  ensureIndex(table: string, path: Path, kind?: 'sort' | 'search'): Promise<Operation>;
  indexes(at: At, table: string): Promise<IndexInfo[]>;

  jobs(branch: string, opts?: JobsOptions): Promise<Page<JobInfo>>;
  job(id: string): Promise<JobInfo>;
  waitJob(id: string): Promise<JobInfo>;
  cancelJob(id: string): Promise<JobInfo>;

  deleteBranch(branch: string, opts?: { cascade?: boolean }): Promise<void>;
  restoreBranch(branch: string, opts?: { cascade?: boolean }): Promise<BranchInfo>;
  purgeBranch(branch: string, opts?: { cascade?: boolean } & Wait): Promise<Operation>;
  pin(rev: string, label: string): Promise<void>;
  unpin(rev: string): Promise<void>;
  setRetention(policy: Retention | 'off' | null, opts?: { branch?: string }): Promise<void>;
  retention(branch: string): Promise<Retention | null>;
  squash(branch: string, opts: SquashOptions & { dry: true }): Promise<Operation<Retained[]>>;
  squash(branch: string, opts?: SquashOptions): Promise<Operation<SquashResult>>;
  forgetRequests(before: string): Promise<{ forgotten: number }>;
}
