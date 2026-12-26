// Files demo (not production) on the keyword `x-file`: a field `{ "$ref": "builtin:File" }`, the built-in this plugin ships
// (`filesPlugin(version)`: File@1 `{ fileId, status, url }`; File@2 adds `size`, `mimeType`, `hash`; File@3, the current
// release, adds `fileName`, `width`, `height`: 0 for a file that is not an image).
// Every member but fileId belongs to the plugin: a write keeps those of a file the row already had (any version of the
// same id; a member that version lacks stays as the row has it), a new file gets `status: "pending"` (and a fileId if it
// has none). `upload(branch, table, id, fileId, info?, { expect? })` marks it uploaded in the Draft (no bytes: a demo;
// File@2 and File@3 take their members from `info`; `expect`: the row's version, as for a put). A commit or a partial commit is refused while a version it publishes holds a
// pending file (`upload_pending`).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { EngineError, type Expect, type Written } from '../../engine/foundation/types/types.ts';
import { fields, map, pointer, type Ctx, type Event, type Node, type Plugin } from '../authoring.ts';
import type { Storage } from '../authoring.ts';
import { holds, type Holds, type Usage } from './store/holds.ts';

const KEYWORD = 'x-file';

type Info = { size?: number; mimeType?: string; hash?: string; fileName?: string; width?: number; height?: number };
// The plugin's methods on a handle of an engine created with it: marks a file of a Draft row uploaded (File@2 on: with info);
// the files the project holds and their bytes (every file it ever uploaded and still keeps: a hold lives until its purge).
export type FilesApi = {
  upload(branch: string, table: string, id: string, fileId: string, info?: Info, opts?: Expect): Promise<Written>; // a row write
  usage(): Promise<{ files: number; bytes: number }>;
};
// On the root handle only: file keys no project holds (the host deletes the bytes, then forgets them; until then a new
// hold of one is `exists`), and the usage of every project (or of these, by name).
export type FilesAdmin = {
  freed(): Promise<string[]>;
  forgetFreed(keys: string[]): Promise<void>;
  usage(projects?: string[]): Promise<Usage[]>;
};
type File = { fileId: string; status: 'pending' | 'uploaded'; url: string } & Info;

// The documents of the releases; their x-ids are shipped, the same in every project (an upgrade derives its ops by them).
const str = (id: string) => ({ type: 'string', 'x-id': id });
const FILE_1 = {
  'x-definition': { version: 1 },
  [KEYWORD]: true,
  'x-id': 'file',
  type: 'object',
  additionalProperties: false,
  required: ['fileId', 'status', 'url'],
  properties: {
    fileId: str('file.id'),
    status: { ...str('file.status'), enum: ['pending', 'uploaded'] },
    url: str('file.url'),
  },
};
const FILE_2 = {
  ...FILE_1,
  'x-definition': { version: 2 },
  required: [...FILE_1.required, 'size', 'mimeType', 'hash'],
  properties: {
    ...FILE_1.properties,
    size: { type: 'integer', default: 0, 'x-id': 'file.size' },
    mimeType: { ...str('file.mime'), default: '' },
    hash: { ...str('file.hash'), default: '' },
  },
};
const FILE_3 = {
  ...FILE_2,
  'x-definition': { version: 3 },
  required: [...FILE_2.required, 'fileName', 'width', 'height'],
  properties: {
    ...FILE_2.properties,
    fileName: { ...str('file.name'), default: '' },
    width: { type: 'integer', default: 0, 'x-id': 'file.width' },
    height: { type: 'integer', default: 0, 'x-id': 'file.height' },
  },
};
// Each version's members beyond File@1 with their blanks (its document's defaults); a file's or an info's values of them.
const BLANKS: Info[] = [{}, { size: 0, mimeType: '', hash: '' }];
BLANKS.push({ ...BLANKS[1], fileName: '', width: 0, height: 0 });
const ownOf = (blank: Info, x: Info): Info => Object.fromEntries(Object.entries(x).filter(([k]) => k in blank));

// Every file object of a row (at each x-file path; '*' = every array element) replaced by fn(file).
const mapFiles = (nodes: Node[], data: unknown, fn: (f: File) => File) =>
  fields(nodes, KEYWORD).reduce((d, f) => map(d, f.keys, (x) => (x && typeof x === 'object' ? fn(x) : x)), data);
const filesOf = (nodes: Node[], data: unknown) => {
  const out: File[] = [];
  mapFiles(nodes, data, (f) => (out.push(f), f));
  return out;
};

const tableOf = async (ctx: Ctx, name: string) => {
  const t = (await ctx.tables()).find((x) => x.name === name);
  if (!t) throw new EngineError('not_found', `no such table: ${name}`);
  return t;
};

type Write = Parameters<NonNullable<Plugin['api']>>[0]['write'];

// Marks a file of a Draft row uploaded (no bytes here), through the write of the handle the plugin's `api` was given; with
// `expect`, exclusive: the row's version is checked first, as for a put.
async function upload(
  write: Write,
  blank: Info,
  branch: string,
  table: string,
  id: string,
  fileId: string,
  info: Info = {},
  o: Expect = {},
) {
  const checked = o.expect !== undefined;
  return write(
    branch,
    async (ctx) => {
      const t = await tableOf(ctx, table);
      const [row] = await ctx.store.byId(t.uid, [id]);
      const shown = async () => row && (await ctx.versions(table, [row.uid]))[0];
      if (checked && (await shown()) !== o.expect)
        throw new EngineError('conflict', `changed since read: ${id}`, [{ table, id }]);
      let hit: File | undefined;
      const mark = (f: File): File => {
        if (f.fileId !== fileId) return f;
        const described = f.status === 'pending' && f.hash ? ownOf(blank, f) : {}; // an imported file's description
        if (
          described.hash &&
          ((info.hash && info.hash !== f.hash) || (info.size !== undefined && info.size !== f.size))
        )
          throw new EngineError('exists', `file ${fileId}: its hash or size is not the one described`);
        return (hit = {
          ...f,
          status: 'uploaded',
          url: `/files/${fileId}`,
          ...ownOf(blank, { ...blank, hash: `sha1:${fileId}`, ...described, ...info }),
        });
      };
      const data = row && mapFiles(t.nodes, row.data, mark);
      if (!hit) throw new EngineError('not_found', `no file ${fileId} in ${table}/${id}`);
      // What this installation holds now, for an import to match. A held key names its bytes for good (old revisions
      // name the file by id): no project, this one included, uploads it again with another hash or size.
      const kept = ownOf(blank, hit);
      if ((await ctx.own(FILES).held([fileId])).some((h) => h.info?.hash !== kept.hash || h.info?.size !== kept.size))
        throw new EngineError('exists', `file ${fileId} is held with another hash or size: write a new file`);
      await ctx.own(FILES).hold([{ key: fileId, info: kept }]);
      await ctx.write(table, [{ uid: row.uid, id, data }], KEYWORD);
      const [written] = await ctx.versions(table, [row.uid]);
      return { version: written };
    },
    checked,
  );
}

// A package's rows (import.ts): a file is shared when this installation holds one of its id with its hash and size (or
// this job does): kept as written and held by this project too, staged with the job; else pending, its description kept.
async function restore(ctx: Ctx, e: Extract<Event, { kind: 'rows' }>, blank: Info) {
  const all = e.rows.flatMap((r) => filesOf(e.nodes, r.data)),
    holds = await ctx.own(FILES).held(
      all.map((f) => f.fileId),
      ctx.job?.id,
    );
  const shared = (f: File) =>
    holds.some((h) => h.key === f.fileId && h.info?.hash === f.hash && h.info?.size === f.size);
  await ctx.own(FILES).hold(
    all.filter(shared).map((f) => ({ key: f.fileId, info: ownOf(blank, f) })),
    ctx.job?.id,
  );
  e.rows = e.rows.map((r) => ({
    ...r,
    data: mapFiles(e.nodes, r.data, (f) => (shared(f) ? f : { ...f, status: 'pending', url: '' })),
  }));
}

// Its tables (store/schema.sql): an import's or apply's staged holds become the project's at its switch and are released
// at its cleanup (failed, cancelled, dry); a purged project's holds are released (a key no project holds is freed).
const PACKAGES = ['import', 'apply'];
export const FILES: Storage<Holds, FilesAdmin> = {
  name: 'files',
  format: 1,
  ddl: readFileSync(new URL('./store/schema.sql', import.meta.url), 'utf8'),
  open: holds,
  switched: async (q, job) => void (PACKAGES.includes(job.kind) && (await holds(q).promote(job.id))),
  cleaned: async (q, job) => void (PACKAGES.includes(job.kind) && (await holds(q).drop(job.id))),
  purged: async (q, gone) => void (gone.project !== undefined && (await holds(q).purge(gone.project))),
  // oxlint-disable-next-line no-restricted-properties -- the plugin API's query, not SQL
  admin: ({ query, call }) => ({
    freed: () => query((own) => own(FILES).freed()),
    forgetFreed: (keys) => call((own) => own(FILES).forget(keys)),
    usage: (projects) => query((own) => own(FILES).usage(projects)),
  }),
};

// `upload` and `usage` exist on each engine handle, bound to that handle's project.
export function filesPlugin(version = 3): Plugin<FilesApi, FilesAdmin> {
  const blank = BLANKS[version - 1];
  return {
    keyword: KEYWORD,
    builtins: { 'builtin:File': [FILE_1, FILE_2, FILE_3][version - 1] },

    async prepare(ctx, e) {
      if (e.kind !== 'rows' || e.by === KEYWORD || !fields(e.nodes, KEYWORD).length) return; // its own write: as marked
      if (e.restore) return restore(ctx, e, blank);
      const t = await tableOf(ctx, e.table);
      const versions = await ctx.store.everHeld(
        t.uid,
        e.rows.map((r) => r.id),
      );
      const stored = versions.flatMap((v) => filesOf(e.nodes, v.data).map((f) => [`${v.id}/${f.fileId}`, f] as const));
      const known = new Map(
        stored.sort(([, a], [, b]) => Number(a.status === 'uploaded') - Number(b.status === 'uploaded')),
      ); // per row and file: an uploaded version wins
      // A file this project holds that no stored version of the row shows any more (a squash removed it): its receipt
      // is the hold. Only a row with stored versions: another row's file does not count.
      const lost = e.rows
        .filter((r) => versions.some((v) => v.id === r.id))
        .flatMap((r) =>
          filesOf(e.nodes, r.data)
            .filter((f) => !known.has(`${r.id}/${f.fileId}`))
            .map((f) => `${r.id}/${f.fileId}` as const),
        );
      for (const h of lost.length ? await ctx.own(FILES).held(lost.map((k) => k.slice(k.indexOf('/') + 1))) : [])
        for (const k of lost)
          if (h.mine && k.endsWith(`/${h.key}`))
            known.set(k, { fileId: h.key, status: 'uploaded', url: `/files/${h.key}`, ...ownOf(blank, h.info ?? {}) });
      const keep =
        (id: string) =>
        (f: File): File =>
          known.has(`${id}/${f.fileId}`)
            ? { ...f, ...known.get(`${id}/${f.fileId}`) }
            : { ...blank, fileId: f.fileId || randomUUID(), status: 'pending', url: '' };
      e.rows = e.rows.map((r) => ({ ...r, data: mapFiles(e.nodes, r.data, keep(r.id)) }));
    },

    async beforeCommit(ctx) {
      const pending: { table: string; id: string }[] = [];
      for (const t of await ctx.tables()) {
        const paths = fields(t.nodes, KEYWORD).map(
          (f) => `$.${f.path.replaceAll('[]', '[*]')}.status ? (@ == "pending")`,
        );
        if (!paths.length) continue;
        pending.push(...(await ctx.store.writtenMatching(t.uid, paths)).map((id: string) => ({ table: t.name, id })));
      }
      if (pending.length)
        throw new EngineError(
          'upload_pending',
          `files not uploaded in: ${pending.map((p) => `${p.table}/${p.id}`).join(', ')}`,
          pending,
        );
    },

    // Each file value of a row: its description and where it sits (export lists it in files.ndjson).
    assets(nodes, data) {
      const out: { key: string; [k: string]: unknown }[] = [];
      for (const x of fields(nodes, KEYWORD))
        map(
          data,
          x.keys,
          (f: File, at) => (
            f &&
              typeof f === 'object' &&
              out.push({
                key: f.fileId,
                fileId: f.fileId,
                digest: f.hash ?? '',
                size: f.size ?? 0,
                mimeType: f.mimeType ?? '',
                url: f.url,
                at: pointer(at),
              }),
            f
          ),
        );
      return out;
    },

    // oxlint-disable-next-line no-restricted-properties -- the plugin API's query, not SQL
    api: ({ write, query, project }): FilesApi => ({
      upload: (branch: string, table: string, id: string, fileId: string, info?: Info, o?: Expect) =>
        upload(write, blank, branch, table, id, fileId, info, o),
      async usage() {
        const [{ files, bytes }] = await query((own) => own(FILES).usage([project]));
        return { files, bytes };
      },
    }),
    storage: FILES,
  };
}

export const files = filesPlugin();
export default files;
