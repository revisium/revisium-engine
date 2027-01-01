// The adapter: an action on the engine's API, its result in the target shape. Writes return their target shapes (a row
// write { version }, a Draft write { draft }, a commit the Revision, an operation { job?, done, result? }), refusals
// pass through as thrown; what is left maps options not changed yet, and normalises results for comparison.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ajv } from 'ajv';
import create, {
  type Admin,
  type At,
  type Found,
  type Page,
  type Operation,
  type MigrateResult,
  type Project,
  type RowChange,
  type SchemaInfo,
  type FilesAdmin,
  type FilesApi,
  type LinksApi,
} from '@revisium/engine';
import { DB, engine, idle, PLUGINS, type Eng } from '../harness/db.ts';
import * as A from './actions.ts';
import type { Act, Point } from './actions.ts';

// gs: migration step ids (`g`) numbered in the order the chain first reads them; drain: the database whose jobs a
// paused engine (no worker) leaves to `settle`
export type Side = {
  e: Eng;
  p: Project<LinksApi & FilesApi> | Admin<LinksApi & FilesApi, FilesAdmin>; // the root until a project is chosen
  prefix: string;
  current: string;
  L: (label: string) => any;
  R: (rev: string) => string; // a revision's label
  gs: string[];
  drain?: string;
};
const PACKAGES = process.env.PACKAGES ?? join(tmpdir(), 'revisium-test-packages');

export const atOf = (s: Side, p: Point): At => (p.pt === 'rev' ? { rev: s.L(p.label).rev } : { branch: p.b, at: p.pt });

// Every page of a paged read (the first one short, so that paging is exercised).
async function pages<T>(read: (o: { after?: string; limit: number }) => Promise<{ items: T[]; next?: string }>) {
  const out: T[] = [];
  for (let next: string | undefined, page; !page || next;) {
    page = await read({ after: next, limit: next ? 1000 : 2 });
    out.push(...page.items);
    next = page.next;
  }
  return out;
}
const allRows = async (s: Side, at: At, table: string) =>
  (await pages((o) => s.p.list(at, table, o))).map((r) => ({ id: r.id, data: r.data, version: r.version }));

export async function engineStep(s: Side, x: Act): Promise<unknown> {
  const b = x.b ?? 'main';
  const a = x.a as any[];
  const ref = (v: unknown) => (typeof v === 'string' && v.startsWith('#') ? s.L(v.slice(1)).version : v);
  const admin = x.call ? s.e.with(x.call) : s.e;
  const p = x.call ? s.p.with(Object.fromEntries(Object.entries(x.call).map(([k, v]) => [k, ref(v)]))) : s.p;
  const exp = (o: any = {}) => (o.expect === undefined ? {} : { expect: o.expect && s.L(o.expect).version }); // null: as is
  const at = (pt: Point) => atOf(s, pt);
  const wait = !x.nowait;
  const save = (o: any) => ({ ...o, ...exp(o), wait });
  const readTable = (t: string) => p.schema(at(A.draft(b)), t);
  const readDefinition = (name: string) => p.definition(at(A.draft(b)), name);
  const steps: Record<string, (...a: any[]) => Promise<unknown>> = {
    project: async (name, o) => {
      await s.e.createProject(s.prefix + name, o);
      s.p = await s.e.project(s.prefix + name);
      s.current = s.prefix + name;
      return { name };
    },
    fork: (name, from) => p.fork(name, at(from)),
    table: (name, doc) => p.createTable(b, name, doc),
    renameTable: (name, to, o) => p.renameTable(b, name, to, exp(o)),
    deleteTable: (name, o) => p.deleteTable(b, name, exp(o)),
    put: (t, id, data, o) => p.put(b, t, id, data, exp(o)),
    putMany: (t, puts: any[]) =>
      p.putMany(
        b,
        t,
        puts.map((r) => ({ id: r.id, data: r.data, ...exp(r) })),
      ),
    patch: (t, id, ops, o) => p.patch(b, t, id, ops, exp(o)),
    patchMany: (t, ids, ops) => p.patchMany(b, t, Array.isArray(ids) ? { ids } : ids, ops, { wait }),
    rename: (t, id, to, o) => p.rename(b, t, id, to, exp(o)),
    remove: (t, id, o) => p.remove(b, t, id, exp(o)),
    removeMany: (t, ids) => p.removeMany(b, t, Array.isArray(ids) ? { ids } : ids, { wait }),
    copy: (t, id, to, o) => p.copy(b, t, id, to, exp(o)),
    batch: (changes: any[]) =>
      p.batch(
        b,
        changes.map((c) => ({
          table: c.table,
          put: c.put?.map((r: any) => ({ id: r.id, data: r.data, ...exp(r) })),
          remove: c.remove?.map((r: any) => ({ id: r.id, ...exp(r) })),
        })),
      ),
    commit: async (o = {}) => (o.dry ? ((await p.commit(b, o)).along ?? []) : p.commit(b, o)), // dry: what it takes along
    publishSet: (name, o) => p.publishChangeSet(b, name, o),
    createSet: (name) => p.createChangeSet(b, name),
    addToSet: (name, sel) => p.addToChangeSet(b, name, sel),
    removeFromSet: (name, sel) => p.removeFromChangeSet(b, name, sel),
    dropSet: (name, o = {}) => p.dropChangeSet(b, name, o),
    sets: async (br) => {
      const sel = (x: A.Sel) =>
        `${x.table}${x.id === undefined ? '' : `/${x.id}`}${x.path ? `:${x.path.join('.')}` : ''}`;
      return Object.fromEntries((await p.changeSets(br)).map((c) => [c.name, c.select.map(sel)]));
    },
    history: (pt, t, id) => pages((o) => p.history(at(pt), t, { ...o, ...(typeof id === 'object' ? id : { id }) })),
    compare: async (from, to, o = {}) => Object.fromEntries((await compared(p, at(from), at(to), o)).map(point)),
    revert: (o = {}) => p.revert(b, { select: o.select }),
    merge: (from, o = {}) => p.merge(b, at(from), o),
    migrate: (ops, o = {}) => p.migrate(b, ops, save(o)).then(reported),
    setSchema: async (t, doc, o = {}) =>
      p.setSchema(b, t, await written(doc, () => readTable(t)), save(o)).then(reported),
    patchSchema: (t, patch, o = {}) => p.patchSchema(b, t, patch, save(o)).then(reported),
    def: (name, doc) => p.createDefinition(b, name, doc),
    deleteDef: (name, o) => p.deleteDefinition(b, name, exp(o)),
    setDef: async (name, doc, o = {}) => {
      const read = () => readDefinition(name);
      const asRead = doc.asRead; // the read itself, as the object form takes it
      const saved = asRead
        ? p.setDefinition(b, await read(), save(o))
        : p.setDefinition(b, name, await written(doc, read), save(o));
      return saved.then(reported);
    },
    patchDef: (name, patch, o = {}) => p.patchDefinition(b, name, patch, save(o)).then(reported),
    exportTo: async (pt, pkg) => {
      const dir = join(PACKAGES, `${process.pid}-${pkg}-${Date.now()}`);
      rmSync(dir, { recursive: true, force: true });
      return { dir, digest: await p.export(at(pt), dir) };
    },
    corrupt: async (pkg, to, row) => corrupted(s.L(pkg).dir, to, row),
    importFrom: (pkg) => p.import('main', s.L(pkg).dir, s.L(pkg).digest, { wait }),
    settle: () => settled(s),
    deleteBranch: (name, o = {}) => p.deleteBranch(name, o).then(() => ({})),
    restoreBranch: (name, o = {}) => p.restoreBranch(name, o).then(() => ({})),
    purgeBranch: (name, o = {}) => p.purgeBranch(name, { cascade: o.cascade, wait }),
    pin: (label, name) => p.pin(s.L(label).rev, name).then(() => ({})),
    unpin: (label) => p.unpin(s.L(label).rev).then(() => ({})),
    setRetention: (policy, o) => p.setRetention(policy, o).then(() => ({})),
    squash: async (o = {}) => {
      const run = await p.squash(b, { policy: o.policy, before: o.before && s.L(o.before).rev, wait, dry: o.dry });
      return o.dry ? run.result!.map((r) => [s.R(r.rev), ...r.keep].join(' ')) : removedAs(s, run);
    },
    deleteProject: (name) => admin.deleteProject(s.prefix + name).then(() => ({})),
    restoreProject: (name) => admin.restoreProject(s.prefix + name).then(() => ({})),
    purgeProject: (name) => admin.purgeProject(s.prefix + name, { wait }),
    open: async (name) => {
      s.p = await s.e.project(s.prefix + name);
      s.current = s.prefix + name;
      return { name };
    },
    release: async (version) => {
      s.e = await engine(DB, version === 1 ? { release: 1, worker: false } : { release: 2 });
      s.p = await s.e.project(s.current);
      return {};
    },
    forgetFreed: (keys) => s.e.forgetFreed(keys).then(() => ({})),
    upload: (t, id, fileId, info, o) => p.upload(b, t, id, fileId, info, exp(o)),
    apply: (pkg, o = {}) => p.apply(b, s.L(pkg).dir, s.L(pkg).digest, { ...o, wait }),
    upgrade: () => p.upgrade(b, { wait }).then(reported),
    cancel: async (label) => stateOf(await p.cancelJob(s.L(label).job)),
    forgetRequests: () => p.forgetRequests(new Date(Date.now() + 1000).toISOString()),
    deleted: async () => (await p.branches({ deleted: true })).map((d) => d.name),
    projects: async () =>
      (await s.e.projects()).flatMap(({ name }) => (name.startsWith(s.prefix) ? [name.slice(s.prefix.length)] : [])),
    freed: async () => (await s.e.freed()).sort(),
    job: async (label) => stateOf(await p.job(s.L(label).job)),
    ensureIndex: (t, path, kind) => p.ensureIndex(t, path, kind).then(() => ({})),
    draftVersion: async (br) => ({ version: (await p.draft(br)).version }),
    backlinks: (pt, t, id) => pages((o) => p.backlinks(at(pt), t, id, o)),
    counts: (pt, t, id, o) => p.backlinkCounts(at(pt), t, id, o),
    linksFrom: async (pt, t, id) =>
      (await p.linksFrom(at(pt), t, id)).sort((x, y) => (JSON.stringify(x.path) < JSON.stringify(y.path) ? -1 : 1)),
    references: (pt, t, field) => pages((o) => p.references(at(pt), t, { ...o, field })),
    query: async (pt, t, q) => (await p.query(at(pt), t, q)).items.map((r) => r.id),
    count: (pt, t, where) => p.count(at(pt), t, { where }),
    search: async (pt, text, o = {}) =>
      (await pages((x) => p.search(at(pt), text, { ...o, ...x }))).map(
        (h) => `${h.table}/${h.id}${h.note ? ' noted' : ''}`,
      ),
    find: (pt, definition, o = {}) => found((x) => p.find(at(pt), definition, { ...o, ...x }), o.limit),
    indexes: async (pt, t) => (await p.indexes(at(pt), t)).map(({ job, ...entry }: any) => entry), // a job id is not stable
    jobs: async (br) => (await pages((o) => p.jobs(br, o))).map((j) => j.kind),
    note: async (pt, t, id) => {
      const n = ((await p.get(at(pt), t, id))?.note ?? null) as any; // errors in path order
      n?.['x-formula']?.errors.sort((x: any, y: any) => (JSON.stringify(x.path) < JSON.stringify(y.path) ? -1 : 1));
      return n;
    },
    // reads, normalised
    see: async (pt, t, id) => {
      const r = await p.get(at(pt), t, id);
      return r && { id: r.id, data: r.data, version: r.version };
    },
    rows: (pt, t) => allRows(s, at(pt), t),
    tables: async (pt) => (await p.tables(at(pt), { host: true })).sort(), // every table: the model's view
    listedTables: async (pt) => (await p.tables(at(pt))).sort(),
    schema: async (pt, t) => bare((await p.schema(at(pt), t)).schema),
    defs: async (pt) => {
      const own = (await p.definitions(at(pt))).filter((d) => !d.name.startsWith('builtin:'));
      return Object.fromEntries(own.map((d) => [d.name, bare(d.schema)]));
    },
    log: async (pt, t) => {
      const entries = (await p.history(at(pt), t, { limit: 1000 })).items.reverse().flatMap((h) => h.log ?? []);
      const g = (id: string) => (s.gs.includes(id) || s.gs.push(id), s.gs.indexOf(id) + 1);
      const op = (o: any) => bare({ ...o, ...(o.id && { id: '+' }), ...(o.target && { target: '+' }) });
      return entries.map((e) => ({ g: g(e.g), ops: e.ops.map(op), ...(e.loss ? { loss: e.loss } : {}) }));
    },
    order: async (pt, t) => ((await p.schema(at(pt), t)).schema as any)['x-order'],
    bundle: async (pt, t, samples: unknown[]) => {
      const ok = new Ajv({ strict: false }).compile((await p.schema(at(pt), t, { bundle: true })).schema);
      return samples.map((x) => ok(x));
    },
    diff: async (from, to) => {
      const keys = (await summed(p, at(from), at(to))).map(diffKey).sort();
      // compare holds the changes diff lists (rows a shape step alone changed left out: then a part of them)
      const changes = await compared(p, at(from), at(to));
      const listed = changes.map((c) => diffKey({ ...c, modified: true })).sort();
      const all = keys.map((k) => k.replace(/ unmodified$/, '')).sort();
      const part = changes.some((c) => c.steps) && listed.every((k, i) => all.includes(k) && k !== listed[i - 1]);
      if (!part && !isDeepStrictEqual(listed, all))
        throw new Error(`compare lists otherwise than diff: ${listed.sort().join(', ')} ~ ${keys.join(', ')}`);
      return keys;
    },
    draftInfo: async (br) => ({ changes: (await p.draft(br)).changes }),
    revisions: async (br) =>
      (await p.revisions(br, { limit: 1000 })).items.map((r) => ({ rev: r.rev, parent: r.parent, message: r.message })),
    branches: () => p.branches(),
    ...versionSteps(s, p, b),
    ...jobSteps(s, p),
  };
  if (!steps[x.k]) throw new Error(`the adapter has no action ${x.k}`);
  return steps[x.k](...a);
}

// compare walked in pages of 2 (paging exercised); an entry as 'table[/id]' with its points (a table's: its steps only)
const compared = (p: Project<LinksApi>, from: At, to: At, o: object = {}) =>
  pages((x) => p.compare(from, to, { ...o, ...x, limit: 2 }));
const point = (c: RowChange) => [
  c.id === undefined ? c.table : `${c.table}/${c.id}`,
  {
    ...(c.kind !== 'changed' && { kind: c.kind }),
    ...(c.renamedFrom && { from: c.renamedFrom }),
    ...(c.note && { note: c.note.after }),
    ...(c.steps && { ops: c.steps.flatMap((e) => e.ops.map((x) => x.op)) }),
    ...(c.diverged && { diverged: true }),
    ...(c.id !== undefined &&
      Object.fromEntries(
        c.fields.map((f) => [f.path.join('.'), [f.before, f.after, f.origin === 'unknown' ? '?' : f.origin]]),
      )),
  },
];
// A save's operation, its report without the target schemas and the engine's node ids (`result` reads it; none: as is).
const reported = (run: Operation<MigrateResult>) => {
  const x = run.result;
  if (!x?.ops) return run;
  const ops = x.ops.map((op) => bare({ ...op, id: undefined }));
  return { ...run, result: { ops, changed: x.changed, failing: x.failing, loss: x.loss } };
};
export const diffKey = (c: { kind: string; table: string; id?: string; renamedFrom?: string; modified: boolean }) =>
  `${c.kind} ${c.table}${c.id === undefined ? '' : `/${c.id}`}${c.renamedFrom ? ` renamed from ${c.renamedFrom}` : ''}${
    c.modified ? '' : ' unmodified'
  }`;
// A schema without the engine's node ids and member order.
export const bare = <T>(doc: T): T =>
  JSON.parse(JSON.stringify(doc), (k, v) => (k === 'x-id' || k === 'x-order' ? undefined : v));

// settle(): every job of every branch of the project ended (a failed or cancelled one too); a deleted project's handle
// shows no branch (not_found), so nothing to wait for there.
// A paused engine's jobs are run by a second engine (its worker on), closed once they ended.
export const shownBranches = (p: Side['p']) =>
  p.branches().catch((e: { code?: string }) => (e.code === 'not_found' ? [] : Promise.reject(e)));
export async function settled(s: Side): Promise<object> {
  const worker = s.drain ? create(s.drain, PLUGINS) : undefined;
  try {
    for (const until = Date.now() + 120_000; Date.now() < until; await new Promise((r) => setTimeout(r, 20))) {
      const open = await Promise.all((await shownBranches(s.p)).map((b) => s.p.jobs(b.name)));
      if (open.every((j) => j.items.length === 0)) return worker ? (await idle(s.drain), {}) : {};
    }
  } finally {
    await worker?.close();
  }
  throw new Error('settle: jobs still running after 120 s');
}

// A copy of a package with one row's data replaced, sealed again (parts' lines, sizes and digests, the manifest).
export function corrupted(from: string, to: string, row: { table: string; id: string; data: unknown }) {
  const dir = `${from}-${to}`;
  cpSync(from, dir, { recursive: true });
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  for (const f of readdirSync(join(dir, 'rows', row.table))) {
    const path = join(dir, 'rows', row.table, f);
    const lines = readFileSync(path, 'utf8').split('\n');
    writeFileSync(
      path,
      lines
        .map((l) => (l && JSON.parse(l).id === row.id ? JSON.stringify({ ...JSON.parse(l), data: row.data }) : l))
        .join('\n'),
    );
  }
  for (const part of m.parts) {
    const bytes = readFileSync(join(dir, part.path));
    Object.assign(part, { size: bytes.length, digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` });
  }
  const text = JSON.stringify(m, null, 2);
  writeFileSync(join(dir, 'manifest.json'), text);
  return { dir, digest: `sha256:${createHash('sha256').update(text).digest('hex')}` };
}

// Regression and feature tests (counted apart): document saves, to the end of the file.
// A document to save: as written, the Draft's read as it is (dsl/schema.ts `asRead`; a table's), or
// (`readBack`) its document read back with root members renamed and added (the ids it read kept).
async function written(doc: any, read: () => Promise<SchemaInfo>) {
  if (doc.asRead) return read();
  if (!doc.renames) return doc;
  const s = (await read()).schema as any;
  const name = (k: string) => doc.renames[k] ?? k;
  const kept = Object.entries(s.properties).map(([k, v]) => [name(k), v]);
  const properties = { ...Object.fromEntries(kept), ...doc.added };
  return { ...s, properties, required: [...s.required.map(name), ...Object.keys(doc.added)] };
}

// Regression and feature tests (counted apart): find. Every page of a definition's values: the places and values; with
// `limit`, the places page by page (where the pages break).
async function found(read: (o: { after?: string; limit?: number }) => Promise<Page<Found>>, limit?: number) {
  const place = (f: Found) => `${f.table}/${f.id}/${f.path.join('.')}`;
  if (!limit) return (await pages(read)).map((f) => ({ at: place(f), value: f.value }));
  const out: string[][] = [];
  for (let next: string | undefined, page; !page || next; next = page.next) {
    page = await read({ after: next, limit });
    out.push(page.items.map(place));
  }
  return out;
}

// Regression and feature tests (counted apart): document versions. A table's or definition's version in the Draft of
// `branch` (the list `definitions()` must show a definition's as `definition()` does); a new project seeded with the
// definitions read at a point, the chain going on in it.
function versionSteps(s: Side, p: Side['p'], branch: string): Record<string, (...a: any[]) => Promise<unknown>> {
  const draft = atOf(s, A.draft(branch));
  return {
    ...paritySteps(s, p),
    schemaVersion: async (table: string) => ({ version: (await p.schema(draft, table)).version }),
    defVersion: async (name: string) => {
      const one = await p.definition(draft, name);
      const listed = (await p.definitions(draft)).find((d) => d.name === name);
      if (listed?.version !== one.version) throw new Error(`definitions() lists ${name} otherwise than definition()`);
      return { version: one.version };
    },
    // File usage, kept in the files plugin's own tables (actions.ts `usage`), compared here: the runner has no literal
    // for it.
    usage: async (names: string[], expected: unknown) => {
      if ('createProject' in p) throw new Error('usage: a project handle, not the root'); // the root's lists projects
      const all = await s.e.usage(names.map((n) => s.prefix + n));
      const here = await p.usage();
      const byName = all.map((u) => [u.project.slice(s.prefix.length), [u.files, u.bytes]]);
      const got = { ...Object.fromEntries(byName), here: [here.files, here.bytes] };
      if (!isDeepStrictEqual(got, expected)) throw new Error(`usage ${JSON.stringify(got)}, expected otherwise`);
      return got;
    },
    seedFrom: async (name: string, from: Point) => {
      await s.e.createProject(s.prefix + name, { definitions: await p.definitions(atOf(s, from)) });
      s.p = await s.e.project(s.prefix + name);
      s.current = s.prefix + name;
      return { name };
    },
  };
}

// Regression and feature tests (counted apart): jobs. A job's public state as '<state>[ <phase>]'; a squash's
// removed revisions by label; a labelled job waited for (`result` reads its operation), or the first side-effect job of
// a labelled write cancelled; a branch's finished jobs as
// '<kind> <state>' (all pages), compared here.
const stateOf = (j: { state: string; phase?: string }) => (j.phase ? `${j.state} ${j.phase}` : j.state);
const removedAs = (s: Side, run: Operation<any>) =>
  run.result?.removed ? { ...run, result: { removed: run.result.removed.map(s.R) } } : run;
function jobSteps(s: Side, p: Side['p']): Record<string, (...a: any[]) => Promise<unknown>> {
  return {
    waitJob: async (label: string) => removedAs(s, reported((await p.waitJob(s.L(label).job)) as Operation<any>)),
    cancelPending: async (label: string) => stateOf(await p.cancelJob(s.L(label).pending[0])), // a write's side-effect job
    finishedJobs: async (branch: string, expected: string[]) => {
      const finished = await pages((o) => p.jobs(branch, { ...o, finished: true }));
      const got = finished.map((j) => `${j.kind} ${j.state}`);
      if (!isDeepStrictEqual(got, expected))
        throw new Error(`finished jobs ${JSON.stringify(got)}, expected otherwise`);
      return got;
    },
  };
}

// Regression and feature tests (counted apart): revision reads, row times and diff counts.
import type { RevisionInfo, RowTimes } from '@revisium/engine';
// A revision as the root reads it: '<label> <branch> parent:<label> [next:<label>] forks:<names> [pin:<pin>]
// [message:<message>] project:<name>' ('?' an unlabelled revision, '-' none), and ' elsewhere' when the project handle
// does not find it (not_found); else the handle reads it as the root does, without `project`.
function paritySteps(s: Side, p: Side['p']): Record<string, (...a: any[]) => Promise<unknown>> {
  const shown = (r: RevisionInfo) =>
    [s.R(r.rev), r.branch, `parent:${r.parent ? s.R(r.parent) : '-'}`, r.next && `next:${s.R(r.next)}`]
      .concat(`forks:${r.forks.join(',') || '-'}`, r.pin && `pin:${r.pin}`, r.message && `message:${r.message}`)
      .filter(Boolean)
      .join(' ');
  return {
    ...auditSteps(s, p),
    revision: async (label: string) => {
      const root = await s.e.revision(s.L(label).rev);
      const own = await p.revision(root.rev).catch((e) => e.code);
      const elsewhere = own === 'not_found';
      if (!elsewhere && !isDeepStrictEqual(root, { ...own, project: s.current }))
        throw new Error(`the project handle reads ${label} otherwise than the root`);
      return `${shown(root)} project:${root.project.slice(s.prefix.length)}${elsewhere ? ' elsewhere' : ''}`;
    },
    times: (pt: Point, table: string, text: string) => timesShown(p, atOf(s, pt), table, text),
    diffSummary: (from: Point, to: Point) => p.diff(atOf(s, from), atOf(s, to), { summary: true }),
  };
}

// Row times: get, query, search (for `text`) and find (of builtin:createdAt) show each row's times as list does, and a
// filter by a time takes the rows those times say. Per row: '<fields holding its createdAt> / <fields holding its
// updatedAt>'.
async function timesShown(p: Side['p'], at: At, table: string, text: string) {
  const rows = await pages((o) => p.list(at, table, o));
  const timesOf = (r: RowTimes) => `${r.createdAt} ${r.updatedAt}`;
  const reads: (RowTimes & { id: string })[] = [
    ...(await pages((o) => p.query(at, table, { take: o.limit, after: o.after }))),
    ...(await pages((o) => p.search(at, text, { ...o, tables: [table] }))),
    ...(await pages((o) => p.find(at, 'builtin:createdAt', { ...o, tables: [table] }))),
  ];
  for (const r of rows) reads.push((await p.get(at, table, r.id))!);
  const otherwise = reads.find((r) => timesOf(rows.find((x) => x.id === r.id)!) !== timesOf(r));
  if (otherwise) throw new Error(`${otherwise.id} shows other times than list does`);
  for (const r of rows) {
    const later = (await p.query(at, table, { where: { updatedAt: { gt: r.updatedAt } } })).items.map((x) => x.id);
    if (
      !isDeepStrictEqual(
        later,
        rows.filter((x) => x.updatedAt > r.updatedAt).map((x) => x.id),
      )
    )
      throw new Error(`updatedAt after ${r.id}'s takes ${later}`);
  }
  const holding = (data: any, time: string) =>
    Object.keys(data)
      .filter((k) => data[k] === time)
      .sort()
      .join(' ');
  return Object.fromEntries(
    rows.map((r) => [r.id, `${holding(r.data, r.createdAt)} / ${holding(r.data, r.updatedAt)}`]),
  );
}

// Diff counts: a diff read with its summary, which counts what its list holds (per table and kind; a table's own entry
// as `table`).
async function summed(p: Side['p'], from: At, to: At) {
  const [changes, summary] = [await p.diff(from, to), await p.diff(from, to, { summary: true })];
  const none = () => ({ added: 0, removed: 0, changed: 0 });
  const counted = { total: none(), tables: {} as Record<string, any> };
  for (const c of changes) {
    const ofTable = (counted.tables[c.table] ??= none());
    if (c.id === undefined) ofTable.table = ofTable.table && ofTable.table !== c.kind ? 'replaced' : c.kind;
    else {
      ofTable[c.kind]++;
      counted.total[c.kind]++;
    }
  }
  if (!isDeepStrictEqual(summary, counted))
    throw new Error(`diff's summary ${JSON.stringify(summary)} ~ its list counted ${JSON.stringify(counted)}`);
  return changes;
}

// Regression and feature tests (counted apart): the audit module. The writer of a row at a point by the audit module's
// `blame`: an actor's id, 'unknown', 'system', or null; with its revision; who changed a point's rows (`editors`); the
// calls the test recorder (harness/recorder.ts) kept since the last such read.
function auditSteps(s: Side, p: Side['p']): Record<string, (...a: any[]) => Promise<unknown>> {
  const audit = (p as any).audit;
  const compared = (what: string, got: unknown, expected: unknown) => {
    if (!isDeepStrictEqual(got, expected))
      throw new Error(`${what}: ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
    return got;
  };
  const by = (who: any) => who.id ?? who;
  const blamed = async (pt: Point, table: string, id: string) => {
    const { writer, revision: r } = (await audit.blame(atOf(s, pt), table, id)) ?? {};
    const revision =
      r && `${s.R(r.rev)} by ${by(r.by)}${r.partial ? ', partial' : ''}${r.message ? `: ${r.message}` : ''}`;
    return { writer: writer ? by(writer.by) : null, revision };
  };
  return {
    writer: async (pt: Point, table: string, id: string, expected: string | null) =>
      compared(`writer of ${table}/${id}`, (await blamed(pt, table, id)).writer, expected),
    blame: async (pt: Point, table: string, id: string, expected: string) => {
      const { writer, revision } = await blamed(pt, table, id);
      return compared(
        `blame of ${table}/${id}`,
        [writer ?? 'no writer', revision].filter(Boolean).join(', '),
        expected,
      );
    },
    editors: async (pt: Point, expected: string[]) => {
      const { items, more } = await audit.editors(atOf(s, pt));
      const shown = [...items.map((i: any) => `${by(i.by)} ${i.rows}`), ...(more ? ['more'] : [])];
      return compared(`editors of ${JSON.stringify(pt)}`, shown, expected);
    },
    // in any order: a job's steps and the calls made meanwhile interleave
    recorded: async (calls: string[]) => {
      const got: string[] = await audit.calls();
      return compared('recorded calls', [...got].sort(), [...calls].sort()) && got;
    },
    audited: async (filter: { job?: string }, events: string[]) => {
      const f = filter.job ? { ...filter, job: s.L(filter.job).job } : filter;
      const items: any[] = (await pages((o) => audit.log({ ...f, ...o }))).reverse();
      const phase = (i: any) => (i.op === 'job' ? [i.detail.kind, i.detail.phase] : []);
      const shown = items.map((i) => [i.op, ...phase(i), i.by.id ?? i.by].join(' '));
      return compared('the journal', shown, events);
    },
  };
}
