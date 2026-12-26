// Import and apply: a package into the Draft of a branch, as one job of kind `import`
// (jobs/generation.ts). `import` takes an empty project and keeps every date (`exact`); `apply` takes one with content. The job:
// `start` (the package complete, the catalog matched and staged at G, changed documents through the document front and
// `migrate`) → `load` per piece (raw, at G) → `reconcile` per table (an apply: adoption by id, refusals, the mirror's
// rows) → `encode` per table (names → uids) → `unstage` (rows equal to the Draft's leave) → `transform` (rows only the
// target has take a changed schema) → `schemas` (their `after` hooks) → `derive` (the write path, `restore`) → `remove`
// (mirror) → `drain` → `unstage` again → `report`; then the switch. Writes without hooks happen only at G, before `derive`.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { EngineError, type ApplyOptions, type ApplyResult, type Select } from '../../foundation/types/types.ts';
import { BUILTIN, catalog, kindOf, writeCatalog, type Schemas } from '../../data/tables/catalog.ts';
import { version } from '../../foundation/schema-model/definitions.ts';
import { ID, nodes } from '../../foundation/schema-model/tree.ts';
import { PACKAGE, ambiguous, lineKind, piecePath, sha } from './export.ts';
import type { Job, Kind, Pass } from '../../runtime/jobs/jobs.ts';
import { declareTargets, schemaEvents, type Uses as Migrating } from '../migrations/job.ts';
import type { Target } from '../migrations/ops.ts';
import type { Ctx, Enqueue } from '../../runtime/plugin-host/plugin.ts';
import { UUID } from '../../data/reads/store/reads.ts';
import { freshStatistics } from '../../foundation/db/store/tx.ts';
import type { Q, Stored } from '../../foundation/db/store.ts';
import { from } from '../../runtime/generations/store/chunks.ts';
import { CATALOG, moveRow, rowsAt } from '../../versioning/versions/store/versions.ts';
import { draftEdited, projectOf } from '../../versioning/branches/store/branches.ts';
import {
  AS_STORED,
  adopt,
  atG,
  clashing,
  countedAtG,
  encodePage,
  everInLineage,
  loadPiece,
  ofOtherTable,
  onlyTarget,
  unstageEqual,
  writeEncoded,
} from './store/package.ts';
import { encodeNames } from '../../data/refs/encode.ts';

const MIRROR_CAP = 10_000;
const NONE = { added: 0, adopted: 0, changed: 0, removed: 0 }; // a table's row counts before any

export type Args = { dir: string; digest: string; exact?: boolean } & Omit<ApplyOptions, 'wait'>;
type Part = { path: string; kind: string; table?: string; n?: number; lines: number; digest: string };
type Line = { kind: string; name: string; uid: string; schema: object };
type Manifest = { format: string; version: number; parts: Part[] };

const invalid = (message: string, rows: Select[] = []): never => {
  throw new EngineError('invalid_data', message, rows);
};
const derived = (project: number, uid: string) =>
  createHash('md5')
    .update(`${project}:${uid}`)
    .digest('hex')
    .replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');

function bytes(dir: string, path: string) {
  if (!existsSync(join(dir, path))) invalid(`${path}: not in the package folder`);
  return readFileSync(join(dir, path));
}

// The manifest of `dir`, when its sha256 is `digest`.
function manifest(dir: string, digest: string): Manifest {
  const b = bytes(dir, 'manifest.json');
  if (sha(b) !== digest) invalid('manifest.json does not have the checksum given');
  const m = JSON.parse(b.toString('utf8'));
  const foreign = m.format !== 'revisium.export' || m.version !== PACKAGE;
  if (foreign) throw new EngineError('unsupported', `not a package this engine reads: ${m.format} ${m.version}`);
  return m;
}

// A part's lines, read whole: the bytes parsed are the bytes checked against the manifest.
function read(dir: string, part: Part): any[] {
  const b = bytes(dir, part.path);
  const lines = b.toString('utf8').split('\n');
  lines.pop();
  const altered = sha(b) !== part.digest || lines.length !== part.lines;
  if (altered) invalid(`${part.path}: its checksum or line count is not the manifest's`);
  return lines.map((l, i) => {
    try {
      return JSON.parse(l);
    } catch {
      return invalid(`${part.path} line ${i + 1}: not JSON`);
    }
  });
}

const pieces = (m: Manifest, table: string) =>
  m.parts.filter((p) => p.kind === 'rows' && p.table === table).sort((a, b) => a.n! - b.n!);
const partOf = (m: Manifest, kind: string) => m.parts.find((p) => p.kind === kind)!;

// One catalog and one file list at their paths; every table of the catalog has pieces 1…k at their paths, nothing else.
function complete(m: Manifest, tables: string[]) {
  for (const [kind, path] of [
    ['catalog', 'catalog.ndjson'],
    ['files', 'files.ndjson'],
  ])
    if (m.parts.filter((p) => p.kind === kind && p.path === path).length !== 1)
      invalid(`the manifest must list ${path} once`);
  const listed = (p: Part) => ['catalog', 'files'].includes(p.kind) || (p.kind === 'rows' && tables.includes(p.table!));
  if (!m.parts.every(listed)) invalid('the manifest lists a part of no table of the catalog');
  const numbered = (t: string) =>
    pieces(m, t).length > 0 && pieces(m, t).every((p, i) => p.n === i + 1 && p.path === piecePath(t, i + 1));
  for (const t of tables) if (!numbered(t)) invalid(`${t}: its pieces are not 1…k at their paths`);
}

// Catalog lines: kind, name, a lowercase uid, an x-id on every node (an import never issues one).
function checked(lines: Line[]) {
  for (const l of lines) {
    const shaped =
      typeof l.name === 'string' &&
      lineKind(l.name) === l.kind &&
      UUID.test(l.uid) &&
      l.schema &&
      typeof l.schema === 'object';
    const valid = shaped && nodes(l.schema).every((n) => n.schema[ID] !== undefined);
    if (!valid)
      invalid(`catalog.ndjson: ${l.name}: a line needs kind, name, a lowercase uid and x-id on every node`, [
        { table: l.name },
      ]);
  }
  return lines;
}

// Built-ins: the package's, the target's and the engine's are the same documents.
function builtins(schemas: Schemas, lines: Line[], cat: Stored[]) {
  const ours = cat.filter((r) => r.id.startsWith(BUILTIN));
  const theirs = lines.filter((l) => l.kind === 'builtin');
  const differs = (r: Stored) =>
    !same(r.data.schema, theirs.find((l) => l.name === r.id)?.schema) ||
    version(r.data.schema) !== version(schemas.shipped[r.id]);
  const differing = [
    ...ours.filter(differs).map((r) => r.id),
    ...theirs.filter((l) => !ours.some((r) => r.id === l.name)).map((l) => l.name),
  ];
  if (differing.length)
    throw new EngineError(
      'upgrade_required',
      `built-ins differ between the package, the project and the engine: ${differing.join(', ')}`,
      differing.map((table) => ({ table })),
    );
}

// A name-matched document takes the target's x-id of the node at each JSON pointer: fields are recognised by place.
function aligned(doc: object, target: object) {
  const s = structuredClone(doc);
  const ids = new Map(nodes(target).map((n) => [n.ptr, n.schema[ID]]));
  for (const n of nodes(s)) if (ids.has(n.ptr)) n.schema[ID] = ids.get(n.ptr);
  return s;
}

// Package definitions and tables against the target's catalog: by derived uid (one the target deleted is refused), else
// by name among entries no package entry matched by uid, else new under the derived uid.
async function match(q: Q, job: Job, project: number, lines: Line[], cat: Stored[]) {
  const uids = lines.map((l) => derived(project, l.uid));
  const ever = new Set(await everInLineage(q, uids, job.branch));
  const byUid = (u: string) => cat.find((r) => r.uid === u);
  const dead = lines.filter((_, i) => !byUid(uids[i]) && ever.has(uids[i]));
  if (dead.length)
    throw new EngineError(
      'invalid_state',
      `deleted in the target, so not restored: ${dead.map((l) => l.name).join(', ')}`,
      dead.map((l) => ({ table: l.name })),
    );
  const free = (r: Stored) => !uids.includes(r.uid);
  return lines.map((l, i) => {
    const to = byUid(uids[i]) ?? cat.find((r) => r.id === l.name && free(r));
    return {
      l,
      uid: to?.uid ?? uids[i],
      to,
      by: byUid(uids[i]) ? ('uid' as const) : to ? ('name' as const) : undefined,
    };
  });
}

// In the enqueue transaction (the branch locked exclusively): the manifest, the target's state, the options.
export async function admitImport(ctx: Ctx, args: Args): Promise<Enqueue> {
  const m = manifest(args.dir, args.digest);
  const tables = new Set(m.parts.map((p) => p.table));
  const edited = await draftEdited(ctx.q, ctx.p);
  const empty = !edited && (await catalog(ctx.q, ctx.p)).content.every((r) => r.id.startsWith(BUILTIN));
  if (args.exact && !empty)
    throw new EngineError('invalid_state', 'import takes an empty project; apply takes one with content');
  if (edited)
    throw new EngineError(
      'invalid_state',
      'the Draft has changes (an edit and its undo count too): commit or revert them first',
    );
  if (args.mirror && args.rowsOf !== undefined)
    throw new EngineError('unsupported', 'mirror takes a whole package: not with rowsOf');
  for (const t of args.rowsOf ?? [])
    if (!tables.has(t)) throw new EngineError('not_found', `no table ${t} in the package`);
  return { kind: args.exact ? 'import' : 'apply', args };
}

export function importer(engine: Migrating, migrate: Kind): Kind {
  // The package checked, its catalog matched and staged at G, the passes planned.
  async function start(ctx: Ctx, job: Job) {
    const a = job.args as Args;
    const m = manifest(a.dir, a.digest);
    const q = ctx.q;
    const cat = (await catalog(q, ctx.p)).content;
    const project = await projectOf(q, job.branch);
    const lines = checked(read(a.dir, partOf(m, 'catalog')));
    const names = lines.filter((l) => l.kind === 'table').map((l) => l.name);
    complete(m, names);
    builtins(engine.schemas, lines, cat);
    const own = [...lines.filter((l) => l.kind === 'definition'), ...lines.filter((l) => l.kind === 'table')];
    const matched = await match(q, job, project, own, cat);
    const staged: { name: string; uid: string; schema: object }[] = [];
    const docs: Record<string, object> = {};
    for (const x of matched) {
      const renamed = x.to && x.to.id !== x.l.name;
      if (!renamed) continue;
      // renames first: a new entry may take the old name
      if (kindOf(x.l.name) === 'table')
        await engine.path.around(ctx, { kind: 'table', table: x.to!.id, to: x.l.name }, () =>
          moveRow(q, ctx.p, CATALOG, x.to!.id, x.l.name),
        );
      else await moveRow(q, ctx.p, CATALOG, x.to!.id, x.l.name);
    }
    for (const { l, to, by, uid } of matched) {
      const doc = by === 'name' ? aligned(l.schema, to!.data.schema) : l.schema;
      const changed = to && !same(doc, to.data.schema);
      if (changed) docs[l.name] = doc;
      if (to) continue;
      const schema =
        l.kind === 'table'
          ? (
              await engine.path.prepare(ctx, {
                kind: 'schema',
                table: l.name,
                schema: l.schema,
                nodes: nodes(l.schema),
              })
            ).schema
          : l.schema;
      await writeCatalog(q, ctx.p, [{ id: l.name, uid, data: { schema } }]);
      staged.push({ name: l.name, uid, schema });
    }
    const mig = Object.keys(docs).length
      ? await migrate.start!(ctx, { ...job, args: { documents: docs, defer: true, cast: a.cast } })
      : { targets: [], ops: [] };
    const onlyInTarget = (r: Stored) => a.mirror && !r.id.startsWith(BUILTIN) && !matched.some((x) => x.uid === r.uid);
    const only = cat.filter(onlyInTarget).map((r) => r.id);
    const drop = [...only.filter((n) => kindOf(n) === 'table'), ...only.filter((n) => kindOf(n) === 'def')]; // tables first: they use the definitions
    const reportPlan = {
      catalog: [
        ...matched.map(({ l, to, by }) => ({
          name: l.name,
          change: !to ? 'added' : l.name in docs ? 'changed' : 'none',
          by,
          ...(to && to.id !== l.name ? { renamedFrom: to.id } : {}),
          ops: (mig.targets as Target[]).find((t) => t.name === l.name)?.ops ?? [],
        })),
        ...drop.map((name) => ({ name, change: 'removed', ops: [] })),
      ],
      rows: {} as ApplyResult['rows'],
    };
    const ts = await engine.schemas.tables(q, ctx.p);
    const at = (name: string) => ({ tbl: ts.find((t) => t.name === name)!.uid, name });
    const chosen = (n: string) => a.rowsOf?.includes(n) ?? true;
    const loaded = names.filter(chosen).map(at);
    for (const t of loaded)
      reportPlan.rows[t.name] = { lines: pieces(m, t.name).reduce((n, p) => n + p.lines, 0), ...NONE };
    const migrated = (mig.targets as Target[])
      .filter((t) => kindOf(t.name) === 'table')
      .map((t) => ({ tbl: t.uid, name: t.name }));
    const fresh = loaded.filter((t) => !migrated.some((x) => x.tbl === t.tbl));
    const written = [...new Map([...loaded, ...migrated].map((t) => [t.tbl, t])).values()];
    const each = (tables: { tbl: string; name: string }[], step: string) => tables.map((t) => ({ ...t, step }));
    const one = (step: string) => [{ tbl: '', name: '', step }];
    const passes: Pass[] = [
      ...loaded.flatMap((t) => pieces(m, t.name).map((part) => ({ ...t, step: 'load', part }))),
      ...(a.exact ? [] : each(loaded, 'reconcile')),
      ...each(loaded, 'encode'),
      ...(a.exact ? [] : each(fresh, 'unstage')),
      ...each(migrated, 'transform'),
      ...one('schemas'),
      ...each(written, 'derive'),
      ...(a.mirror ? one('remove') : []),
      ...one('drain'),
      ...(a.exact ? [] : [...one('unstage'), ...one('report')]),
    ];
    const rowLines = Object.values(reportPlan.rows).reduce((n, r) => n + r.lines, 0); // read by `load`, then (at most) by `derive`
    return {
      ...mig,
      passes,
      project,
      staged,
      report: reportPlan,
      drop,
      remove: [],
      files: 0,
      loaded: loaded.map((t) => t.name),
      total: 2 * rowLines,
    };
  }

  // One piece: inserted raw at G under derived uids (bulk: the step writes no other row) (data as read: references are names until `encode`). Dates: an import
  // keeps both; an apply keeps the row's own `created` when it has one and takes the time of the apply as `updated`.
  async function load(ctx: Ctx, job: Job, pass: Pass) {
    const part: Part = pass.part;
    const rows = read(job.args.dir, part);
    const uids = new Set<string>();
    const out = rows.map((r, i) => {
      const wellFormed =
        r &&
        UUID.test(r.uid) &&
        typeof r.id === 'string' &&
        r.data &&
        typeof r.data === 'object' &&
        typeof r.createdAt === 'string' &&
        typeof r.updatedAt === 'string';
      if (!wellFormed)
        invalid(`${part.path} line ${i + 1}: a row needs a lowercase uid, an id, data and both dates`, [
          { table: pass.name },
        ]);
      const uid = derived(job.plan.project, r.uid);
      if (uids.has(uid))
        invalid(`${part.path} line ${i + 1}: uid ${r.uid} is given twice`, [{ table: pass.name, id: r.id }]);
      uids.add(uid);
      return { uid, id: r.id, data: r.data, c: r.createdAt, u: r.updatedAt };
    });
    await loadPiece(ctx.q, job, pass.tbl, out, !!job.args.exact).catch((e) =>
      e.code === '23505'
        ? invalid(`${part.path}: a uid or an id is given twice in the package`, [{ table: pass.name }])
        : Promise.reject(e),
    );
    const t = (await ctx.tables()).find((x) => x.uid === pass.tbl)!;
    job.plan.files += rows.reduce(
      (n, r) => n + engine.plugins.reduce((k, pl) => k + (pl.assets?.(t.nodes, r.data).length ?? 0), 0),
      0,
    );
    job.scanned += rows.length;
    return null;
  }

  // An apply, per loaded table: a package row with no version below re-keyed onto the row holding its id that the package
  // does not match (adoption: its uid and `created` kept); then refused: a row of another table of the target, an id held by
  // a row the package does not match; `mirror`: rows only the target has are planned for removal.
  async function reconcile(ctx: Ctx, job: Job, pass: Pass) {
    await freshStatistics(ctx.q); // the loads may have doubled the table: plan the passes on its new size
    const q = ctx.q;
    const named = (rs: { id: string }[]) => rs.map((r) => ({ table: pass.name, id: r.id }));
    const other = await ofOtherTable(q, job, pass.tbl);
    if (other.length)
      throw new EngineError(
        'exists',
        `${pass.name}: rows of the package belong to another table of the target: ${other.map((r) => r.id).join(', ')}`,
        named(other),
      );
    const adopted = await adopt(q, job, pass.tbl);
    job.plan.report.rows[pass.name].adopted += adopted.length;
    const clash = await clashing(q, job, pass.tbl);
    if (clash.length)
      throw new EngineError(
        'exists',
        `${pass.name}: ids of the package are held by rows it does not match: ${clash.map((r) => r.id).join(', ')}; rename or remove them`,
        named(clash),
      );
    if (!job.args.mirror) return null;
    const gone = await onlyTarget(q, job, pass.tbl, MIRROR_CAP + 1);
    job.plan.remove.push(...gone.map((r) => ({ table: pass.name, tbl: pass.tbl, uid: r.uid, id: r.id })));
    if (job.plan.remove.length > MIRROR_CAP)
      throw new EngineError(
        'too_large',
        `mirror would remove more than ${MIRROR_CAP} rows: remove them with removeMany first`,
      );
    return null;
  }

  // Names → uids against the generation, written back in place (the raw rows of the package only, so far).
  async function encode(ctx: Ctx, job: Job, pass: Pass) {
    const t = (await ctx.tables()).find((x) => x.uid === pass.tbl)!;
    if (!engine.edges.edgesOf(t.nodes).length) return null;
    const rows = await encodePage(ctx.q, job, pass.tbl, from(job));
    const [{ rows: out }] = await encodeNames(engine.edges, ctx, [{ t, rows }]);
    const changed = out.filter((r, i) => !same(r.data, rows[i].data));
    if (changed.length)
      await writeEncoded(
        ctx.q,
        job,
        changed.map((r) => ({ uid: r.uid, data: r.data })),
      );
    return rows.length ? rows.at(-1).id : null;
  }

  // Versions at G equal (id, data, note) to the row's version in the Draft leave: no change, no trace. One table, or all.
  async function unstage(ctx: Ctx, job: Job, pass: Pass) {
    await unstageEqual(ctx.q, job, pass.tbl || null);
    return null;
  }

  // The schemas staged at `start` verified (their `after` hooks) in the catalog as it now is; the file list counted.
  async function schemas(ctx: Ctx, job: Job) {
    ambiguous(engine.edges, await engine.schemas.tables(ctx.q, ctx.p));
    await schemaEvents(engine, ctx, job, [...job.plan.staged, ...job.plan.targets]);
    const listed = read(job.args.dir, partOf(manifest(job.args.dir, job.args.digest), 'files')).filter((f) =>
      job.plan.loaded.includes(f?.table),
    ).length;
    if (listed !== job.plan.files)
      invalid(`files.ndjson lists ${listed} files of the rows loaded; the rows hold ${job.plan.files}`);
    return null;
  }

  // Mirror: the rows planned, all staged, then all verified; then the tables and definitions only the target has.
  async function remove(ctx: Ctx, job: Job) {
    await engine.path.write(
      ctx,
      job.plan.remove.map((r: any) => ({ name: r.table, gone: [r] })),
    );
    for (const name of job.plan.drop as string[]) {
      if (kindOf(name) === 'table')
        await engine.path.around(ctx, { kind: 'table', table: name, to: null }, () =>
          moveRow(ctx.q, ctx.p, CATALOG, name, null),
        );
      else await moveRow(ctx.q, ctx.p, CATALOG, name, null);
    }
    return null;
  }

  // The rows per table, counted from G against the Draft: what `diff` will show.
  async function report(ctx: Ctx, job: Job) {
    const rows = await countedAtG(ctx.q, job);
    const names = new Map((await ctx.tables()).map((t) => [t.uid, t.name]));
    for (const { tbl, ...counts } of rows) {
      const name = names.get(tbl);
      if (name === undefined) continue;
      job.plan.report.rows[name] ??= { lines: 0, ...NONE };
      Object.assign(job.plan.report.rows[name], counts);
    }
    return null;
  }

  return {
    start,
    steps: { load, reconcile, encode, unstage, schemas, remove, report },
    copy: (job, tbl) => ({ ...AS_STORED, ...migrate.copy!(job, tbl), fresh: true, changed: false }), // only rows the package did not bring
    lost: migrate.lost,
    counted: migrate.counted,
    transformed: migrate.transformed, // a changed document's casts and losses
    match: atG, // derive: the rows at G
    only: true,
    every: true,
    keep: (job) => !!job.args.exact,
    // Rows of a package: the files plugin restores them; references compare with the rows as in the Draft.
    event: async (ctx, job, rows) => ({
      restore: true,
      before: [
        ...(
          await rowsAt(
            ctx.q,
            { branch: job.branch, rev: job.base },
            rows.map((r) => r.uid),
          )
        ).entries(),
      ].flatMap(([uid, r]) => (r.id === null ? [] : [{ uid, ...r }])),
    }),
    // A changed document leaves the Draft holding a migration.
    async switched(q, job) {
      if (job.plan.targets.length) await migrate.switched!(q, job);
    },
    declare: (q, job) => declareTargets(engine, q, job, [...job.plan.staged, ...job.plan.targets]),
    result: (job) => (job.args.exact ? undefined : job.plan.report), // an apply's report
  };
}
