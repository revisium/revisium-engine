// The vocabulary: actions and expectations as plain values (an array of them is a chain: it prints as code, the generator
// builds it, the shrinker cuts it). Points: draft(b?), head(b?), rev(label). A write names its result by `{ label }` in
// its options; `{ expect: label }` passes the version that label holds.
export type Point = { pt: 'draft' | 'head'; b: string } | { pt: 'rev'; label: string };
export type Sel = { table: string; id?: string; path?: string[] };
// call: the call context (`with`: request, expectDraft as '#<draftVersion label>', actor)
export type Act = {
  k: string;
  a: unknown[];
  b?: string;
  refuse?: { code: string; subjects?: Sel[] };
  nowait?: true;
  call?: Record<string, unknown>;
};
export type Step = Act | Step[];
type Opts = { label?: string; expect?: string | null; dry?: true }; // expect null: create only

export const draft = (b = 'main'): Point => ({ pt: 'draft', b });
export const head = (b = 'main'): Point => ({ pt: 'head', b });
export const rev = (label: string): Point => ({ pt: 'rev', label });
export const isPoint = (v: unknown): v is Point => typeof v === 'object' && v !== null && 'pt' in v;

// Where each kind takes its options (label, expect, select, ...); kinds absent take none.
export const OPTS: Record<string, number> = {
  table: 2,
  renameTable: 2,
  deleteTable: 1,
  put: 3,
  putMany: 2,
  patch: 3,
  patchMany: 3,
  rename: 3,
  remove: 2,
  removeMany: 2,
  copy: 3,
  batch: 1,
  commit: 0,
  revert: 0,
  migrate: 1,
  setSchema: 2,
  patchSchema: 2,
  setDef: 2,
  deleteDef: 1,
  upload: 4,
  importFrom: 1,
  merge: 1,
  publishSet: 1,
  squash: 0,
  purgeBranch: 1,
  purgeProject: 1,
  apply: 1,
  upgrade: 0,
};
export const optsOf = (x: Act): Opts => (x.a[OPTS[x.k] ?? -1] ?? {}) as Opts;

const act =
  (k: string) =>
  (...a: unknown[]): Act => {
    while (a.length && a.at(-1) === undefined) a.pop();
    return { k, a };
  };
type Fn<A extends unknown[]> = (...a: A) => Act;
type W = Opts & Record<string, unknown>;

// writes
export const project: Fn<[name: string, o?: { root?: string }]> = act('project'); // root: its first branch
export const fork: Fn<[name: string, from: Point]> = act('fork');
export const table: Fn<[name: string, schema: object, o?: W]> = act('table');
export const renameTable: Fn<[name: string, to: string, o?: W]> = act('renameTable');
export const deleteTable: Fn<[name: string, o?: W]> = act('deleteTable');
export const put: Fn<[table: string, id: string, data: unknown, o?: W]> = act('put');
export const putMany: Fn<[table: string, rows: ({ id: string; data: unknown } & Opts)[], o?: W]> = act('putMany');
export const patch: Fn<[table: string, id: string, ops: object[], o?: W]> = act('patch');
type Many = string[] | { where?: object }; // ids, or a filter (not modelled)
export const patchMany: Fn<[table: string, rows: Many, ops: object[], o?: W]> = act('patchMany');
export const rename: Fn<[table: string, id: string, to: string, o?: W]> = act('rename');
export const remove: Fn<[table: string, id: string, o?: W]> = act('remove');
export const removeMany: Fn<[table: string, rows: Many, o?: W]> = act('removeMany');
export const copy: Fn<[table: string, id: string, to: string, o?: W]> = act('copy');
export const batch: Fn<[changes: { table: string; put?: object[]; remove?: object[] }[], o?: W]> = act('batch');
export const commit: Fn<[o?: W & { select?: Sel[]; dry?: true }]> = act('commit'); // dry: `result` reads what it takes along
export const revert: Fn<[o?: W & { select?: Sel[] }]> = act('revert');
export const merge: Fn<[from: Point, o?: W & { select?: Sel[]; resolve?: object[]; allowLoss?: true }]> = act('merge');
export const migrate: Fn<[ops: object[], o?: W]> = act('migrate');
// schema saves: `{ allowLoss, cast: 'lenient', dry }` (dry: the preview, nothing written; `result` reads it)
export const setSchema: Fn<[table: string, doc: object, o?: W]> = act('setSchema');
export const patchSchema: Fn<[table: string, patch: object[], o?: W]> = act('patchSchema');
export const def: Fn<[name: string, doc: object]> = act('def');
export const setDef: Fn<[name: string, doc: object, o?: W]> = act('setDef'); // doc `{ schema }`: the builder's form
export const deleteDef: Fn<[name: string, o?: W]> = act('deleteDef');
export const exportTo: Fn<[at: Point, pkg: string]> = act('exportTo');
export const corrupt: Fn<[pkg: string, to: string, row: { table: string; id: string; data: unknown }]> = act('corrupt');
export const importFrom: Fn<[pkg: string, o?: W]> = act('importFrom');
export const settle: Fn<[]> = act('settle');
export const ensureIndex: Fn<[table: string, path: string[], kind?: 'sort' | 'search']> = act('ensureIndex');
// change sets (not modelled: literals decide); `sets` reads each set's selection as 'table/id:path'
export const createSet: Fn<[name: string]> = act('createSet');
export const addToSet: Fn<[name: string, select: Sel[]]> = act('addToSet');
export const removeFromSet: Fn<[name: string, select: Sel[]]> = act('removeFromSet');
export const publishSet: Fn<[name: string, o?: W]> = act('publishSet');
export const dropSet: Fn<[name: string, o?: { revert?: true }]> = act('dropSet');
// retention, files, packages, jobs (not modelled: the model goes blind, literals decide). `pin`/`unpin`/`squash
// { before }` name revisions by label; `squash({ dry })` is the dry run: '<label> <reason …>' per revision, newest first
type Cascade = W & { cascade?: true };
export const deleteBranch: Fn<[name: string, o?: Cascade]> = act('deleteBranch');
export const restoreBranch: Fn<[name: string, o?: Cascade]> = act('restoreBranch');
export const purgeBranch: Fn<[name: string, o?: Cascade]> = act('purgeBranch');
export const pin: Fn<[rev: string, name: string]> = act('pin');
export const unpin: Fn<[rev: string]> = act('unpin');
export const setRetention: Fn<[policy: object | 'off' | null, o?: { branch?: string }]> = act('setRetention');
export const squash: Fn<[o?: W & { policy?: object; before?: string }]> = act('squash');
export const deleteProject: Fn<[name: string]> = act('deleteProject');
export const restoreProject: Fn<[name: string]> = act('restoreProject');
export const purgeProject: Fn<[name: string, o?: W]> = act('purgeProject');
export const release: Fn<[version: 1 | 2 | 3]> = act('release'); // the chain goes on with last year's engine or this year's
export const open: Fn<[name: string]> = act('open'); // the chain continues in an existing project (a handle taken now)
export const forgetFreed: Fn<[keys: string[]]> = act('forgetFreed');
export const upload: Fn<[table: string, id: string, fileId: string, info?: object, o?: W]> = act('upload');
export const apply: Fn<[pkg: string, o?: W & { rowsOf?: string[]; mirror?: true }]> = act('apply');
export const upgrade: Fn<[o?: W]> = act('upgrade');
export const cancel: Fn<[job: string]> = act('cancel'); // the job of a labelled `nowait` action
export const forgetRequests: Fn<[]> = act('forgetRequests'); // every stored request id of the project, up to now
export const draftVersion: Fn<[branch: string, label: string]> = act('draftVersion'); // for `as({ expectDraft: '#label' })`
// expectations (a literal last argument: the engine must read exactly it; without one the model decides)
export const see: Fn<[at: Point, table: string, id: string, data?: unknown]> = act('see');
export const rows: Fn<[at: Point, table: string, rows?: Record<string, unknown>]> = act('rows');
export const tables: Fn<[at: Point, names?: string[]]> = act('tables');
export const schema: Fn<[at: Point, table: string, doc?: object]> = act('schema');
export const defs: Fn<[at: Point, docs?: Record<string, object>]> = act('defs'); // project definitions by bare name
// not modelled (literal only): the migration log of a table (oldest step first; `g` as a step number, an op's node id
// as `'+'` when present), the root's x-order, the bundle's verdicts on sample rows (a plain Ajv), the last result
export const log: Fn<[at: Point, table: string, entries?: object[]]> = act('log');
export const order: Fn<[at: Point, table: string, keys?: string[]]> = act('order');
export const bundle: Fn<[at: Point, table: string, samples: unknown[], verdicts?: boolean[]]> = act('bundle');
export const result: Fn<[shape?: unknown]> = act('result');
export const diff: Fn<[from: Point, to: Point, keys?: string[]]> = act('diff');
export const revisions: Fn<[branch: string, labels?: string[]]> = act('revisions'); // '<label>[: <message>]'
export const branches: Fn<[names?: string[]]> = act('branches');
export const draftInfo: Fn<[branch: string, info?: { changes: boolean }]> = act('draftInfo');
export const checkpoint: Fn<[]> = act('checkpoint');
// links (modelled: backlinks all pages, backlinkCounts, linksFrom by path)
export const backlinks: Fn<[at: Point, table: string, id: string, refs?: object[]]> = act('backlinks');
export const counts: Fn<[at: Point, table: string, id: string, o?: { upTo?: number }, counts?: object[]]> =
  act('counts');
export const linksFrom: Fn<[at: Point, table: string, id: string, links?: object[]]> = act('linksFrom');
// literal only: table and field references (all pages), a query page's ids, count, search hits as 'table/id' (all
// pages; ' noted' with a note), indexes, the kinds of a branch's unfinished jobs, a row's note
export const references: Fn<[at: Point, table: string, field?: string[], refs?: object[]]> = act('references');
export const query: Fn<[at: Point, table: string, q: object, ids?: string[]]> = act('query');
export const count: Fn<[at: Point, table: string, where?: object, n?: number]> = act('count');
export const search: Fn<[at: Point, text: string, o?: object, hits?: string[]]> = act('search');
export const indexes: Fn<[at: Point, table: string, infos?: object[]]> = act('indexes');
export const jobs: Fn<[branch: string, kinds?: string[]]> = act('jobs');
export const note: Fn<[at: Point, table: string, id: string, note?: unknown]> = act('note');
// a row's or table's history as '<label|draft> <kind>[ from <id>]', newest first; compare by 'table[/id]': its field
// points as { 'a.b': [before, after, origin] } with `kind` (not changed), `from` (renamed), `note`, `ops`, `diverged`
export const history: Fn<[at: Point, table: string, id?: string | { rowCounts: true }, entries?: string[]]> =
  act('history');
export const compare: Fn<[from: Point, to: Point, o?: object, changes?: object]> = act('compare');
export const sets: Fn<[branch: string, sets?: Record<string, string[]>]> = act('sets');
// literal only: deleted branches, live projects and freed file keys (names); a labelled job's state
export const deleted: Fn<[names?: string[]]> = act('deleted');
export const projects: Fn<[names?: string[]]> = act('projects');
export const freed: Fn<[keys?: string[]]> = act('freed');
export const job: Fn<[label: string, state?: string]> = act('job');
const LITERAL_ONLY = [
  'references',
  'query',
  'count',
  'search',
  'find',
  'indexes',
  'jobs',
  'note',
  'history',
  'compare',
  'sets',
  'deleted',
  'projects',
  'freed',
  'job',
];
export const UNMODELLED = new Set(['log', 'order', 'bundle', 'result', 'draftVersion', 'ensureIndex', ...LITERAL_ONLY]);
export const READS = new Set([
  'see',
  'rows',
  'tables',
  'schema',
  'defs',
  'diff',
  'revisions',
  'branches',
  'draftInfo',
  'backlinks',
  'counts',
  'linksFrom',
  ...LITERAL_ONLY,
  'log',
  'order',
  'bundle',
  'result',
  'draftVersion',
]);

// modifiers
export const on = (b: string, ...steps: Step[]): Act[] => flat(steps).map((x) => ({ ...x, b }));
export const refused = (code: string, subjects: Sel[] | undefined, x: Act | Act[]): Act => ({
  ...(Array.isArray(x) ? x[0] : x), // one action, or `on(b, action)`
  refuse: { code, subjects },
});
export const nowait = (x: Act): Act => ({ ...x, nowait: true });
export const as = (call: Record<string, unknown>, x: Act): Act => ({ ...x, call });
export const flat = (steps: Step[]): Act[] => steps.flatMap((s) => (Array.isArray(s) ? flat(s) : [s]));

// A chain as code, ready to paste into a chain file.
export function print(x: Act): string {
  const show = (v: unknown) => (isPoint(v) ? pointCode(v) : JSON.stringify(v));
  let code = `${x.k}(${x.a.map(show).join(', ')})`;
  if (x.nowait) code = `nowait(${code})`;
  if (x.call) code = `as(${JSON.stringify(x.call)}, ${code})`;
  if (x.refuse) code = `refused(${JSON.stringify(x.refuse.code)}, ${show(x.refuse.subjects)}, ${code})`;
  return x.b ? `on(${JSON.stringify(x.b)}, ${code})` : code;
}
const pointCode = (p: Point) =>
  p.pt === 'rev' ? `rev(${JSON.stringify(p.label)})` : `${p.pt}(${JSON.stringify(p.b)})`;

// Regression and feature tests (counted apart): find. A definition's values: { at: 'table/id/path', value } (all
// pages); with `limit`, each page's places.
export const find: Fn<[at: Point, definition: string, o?: object, found?: unknown[]]> = act('find');

// Document versions: a table's or definition's version in the Draft, labelled for `{ expect: label }`; a patch of a
// definition's document; a new project seeded with the definitions read at a point (the chain goes on in it).
export const schemaVersion: Fn<[table: string, label: string]> = act('schemaVersion');
export const defVersion: Fn<[name: string, label: string]> = act('defVersion');
export const patchDef: Fn<[name: string, patch: object[], o?: W]> = act('patchDef');
export const seedFrom: Fn<[name: string, from: Point]> = act('seedFrom');
OPTS.patchDef = 2;
READS.add('schemaVersion').add('defVersion');

// File usage as [files, bytes], from the root for each project named (one gone is absent)
// and from the current project's handle as `here`.
export const usage: Fn<[projects: string[], usage?: Record<string, number[]>]> = act('usage');
READS.add('usage');
UNMODELLED.add('usage');

// Host tables: the tables as `tables(at)` lists them without `{ host: true }` (literal only; `tables` reads all).
export const listedTables: Fn<[at: Point, names?: string[]]> = act('listedTables');
UNMODELLED.add('listedTables');
READS.add('listedTables');

// Jobs: a labelled job waited for (`result` reads its operation); the side-effect job of a
// labelled write cancelled; a branch's finished jobs as '<kind> <state>', oldest first (all pages).
export const waitJob: Fn<[label: string]> = act('waitJob');
export const cancelPending: Fn<[label: string]> = act('cancelPending');
export const finishedJobs: Fn<[branch: string, jobs: string[]]> = act('finishedJobs');
UNMODELLED.add('waitJob').add('cancelPending').add('finishedJobs');
READS.add('finishedJobs');

// Revision reads, row times and diff counts (literal only). A revision by its label as the root reads it, the project
// handle checked against it (rev, parent and next as labels; no commit time); a table's rows by the data fields holding
// each one's createdAt and updatedAt (every read checked to show the same times); diff's counts.
export const revision: Fn<[label: string, info?: string]> = act('revision');
export const times: Fn<[at: Point, table: string, text: string, fields?: object]> = act('times');
export const diffSummary: Fn<[from: Point, to: Point, counts?: object]> = act('diffSummary');
for (const k of ['revision', 'times', 'diffSummary']) {
  READS.add(k);
  UNMODELLED.add(k);
}

// The members of a File@3 that its upload fills (blank before it, also after an upgrade).
export const blankFile = { size: 0, mimeType: '', hash: '', fileName: '', width: 0, height: 0 };

// Audit (literal only, compared in the adapter): the writer of a row at a point (an actor's id, 'unknown',
// 'system', or null: no record); the calls the recorder kept since the last `recorded`, as
// '<method>[: <fact>, …]' ('job <kind>: …' for a job's step), in any order.
export const writer: Fn<[at: Point, table: string, id: string, by: string | null]> = act('writer');
export const recorded: Fn<[calls: string[]]> = act('recorded');
// The audit journal (literal only): the project's journal (`audit.log` of the module, every page), oldest first, each
// event as '<op>[ <job kind> <phase>] <by>'; a filter's `job` names a labelled job.
export const audited: Fn<[filter: object, events: string[]]> = act('audited');
// Blame (literal only): `writer` reads the module's `blame`; `blame` also its revision, as
// '<writer, or no writer>[, <revision label> by <actor>[, partial][: <message>]]'.
export const blame: Fn<[at: Point, table: string, id: string, shown: string]> = act('blame');
// Editors (literal only): who changed the rows a revision or a Draft changed, as '<actor> <rows>', most rows first.
export const editors: Fn<[at: Point, shown: string[]]> = act('editors');
for (const k of ['writer', 'recorded', 'audited', 'blame', 'editors']) {
  READS.add(k);
  UNMODELLED.add(k);
}
