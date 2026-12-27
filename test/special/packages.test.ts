// Package format: packages edited by hand and sealed again (the parts' lines, sizes and checksums, the
// manifest), which no public call can make: each refused at import with nothing imported, or imported as the edit says.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { closeAll, DB, engine, q } from '../harness/db.ts';
import { num, obj, str } from '../dsl/schema.ts';

after(closeAll);
const draft = { branch: 'main', at: 'draft' } as const;
const BOOKS = 'rows/books/00001.ndjson';
const sha = (b: Buffer | string) => `sha256:${createHash('sha256').update(b).digest('hex')}`;
type Package = { dir: string; digest: string };
type Lines = Record<string, any>[];
// A copy of `from` with `edit` applied to the parsed lines of each file it names (null: the part left out), sealed again.
function resealed(from: Package, name: string, edit: Record<string, ((lines: Lines) => Lines) | null>): Package {
  const dir = `${from.dir}-${name}`;
  cpSync(from.dir, dir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  for (const [path, fn] of Object.entries(edit)) {
    if (!fn) continue;
    const lines = readFileSync(join(dir, path), 'utf8')
      .split('\n')
      .slice(0, -1)
      .map((l) => JSON.parse(l));
    writeFileSync(
      join(dir, path),
      fn(lines)
        .map((l) => `${JSON.stringify(l)}\n`)
        .join(''),
    );
  }
  manifest.parts = manifest.parts.filter((part: any) => edit[part.path] !== null);
  for (const part of manifest.parts) {
    const bytes = readFileSync(join(dir, part.path));
    Object.assign(part, { lines: bytes.toString().split('\n').length - 1, size: bytes.length, digest: sha(bytes) });
  }
  const text = JSON.stringify(manifest, null, 2);
  writeFileSync(join(dir, 'manifest.json'), text);
  return { dir, digest: sha(text) };
}
let copies = 0;
async function refusedImport(root: any, what: string, pkg: Package, code: string, message: RegExp) {
  await root.createProject(`copy-${++copies}`);
  const copy = await root.project(`copy-${copies}`);
  await assert.rejects(copy.import('main', pkg.dir, pkg.digest), { code, message }, what);
  assert.deepEqual(await copy.tables(draft), [], 'nothing imported');
}

void test('hand-edited packages: a piece changed after the import started, a wrong digest, a part left out, a uid twice, a node without x-id, another built-in document; a file of another size arrives pending; a number JavaScript cannot hold is not exported', async () => {
  const idle = await engine(DB, { worker: false });
  await idle.createProject('bookshop', { tables: { authors: obj({ name: str }) } });
  const shop: any = await idle.project('bookshop');
  await shop.createTable('main', 'books', obj({ title: str, pages: num, cover: { $ref: 'builtin:File' } }));
  await shop.put('main', 'authors', 'tolstoy', { name: 'Leo Tolstoy' });
  for (const id of ['war-and-peace', 'anna-karenina'])
    await shop.put('main', 'books', id, { title: id, pages: 1000, cover: { fileId: `${id}-cover-${Date.now()}` } });
  const cover = (await shop.get(draft, 'books', 'war-and-peace')).data.cover.fileId;
  await shop.upload('main', 'books', 'war-and-peace', cover, { size: 5, mimeType: 'image/png', hash: 'sha256:aa' });
  await shop.upload(
    'main',
    'books',
    'anna-karenina',
    (await shop.get(draft, 'books', 'anna-karenina')).data.cover.fileId,
  );
  const { rev: released } = await shop.commit('main');
  const dir = join(tmpdir(), `revisium-special-${process.pid}-bookshop`);
  const pkg = { dir, digest: await shop.export({ rev: released }, dir) };

  await idle.createProject('late');
  const { job: queued } = await (await idle.project('late')).import('main', dir, pkg.digest, { wait: false });
  const piece = join(dir, BOOKS); // the manifest kept: the piece no longer has its checksum (same line count)
  const original = readFileSync(piece, 'utf8');
  writeFileSync(piece, original.replace('"pages":1000', '"pages":1001'));
  const late = await (await engine()).project('late'); // a worker
  await assert.rejects(late.waitJob(queued!), /checksum or line count/, 'a piece changed after the start');
  assert.deepEqual(await late.tables(draft), []);
  writeFileSync(piece, original);

  const root = await engine();
  await refusedImport(
    root,
    'a wrong digest',
    { dir, digest: sha('another manifest') },
    'invalid_data',
    /checksum given/,
  );
  await refusedImport(
    root,
    'a part left out',
    resealed(pkg, 'part-left-out', { [BOOKS]: null }),
    'invalid_data',
    /books: its pieces/,
  );
  const uidTwice = resealed(pkg, 'uid-twice', { [BOOKS]: ([a, b]) => [a, { ...b, uid: a.uid }] });
  await refusedImport(root, 'a uid twice in a piece', uidTwice, 'invalid_data', /twice/);
  const authorUid = (dir: string) => JSON.parse(readFileSync(join(dir, 'rows/authors/00001.ndjson'), 'utf8')).uid;
  const acrossTables = resealed(pkg, 'uid-in-two-tables', {
    [BOOKS]: ([a, ...rest]) => [{ ...a, uid: authorUid(dir) }, ...rest],
  });
  await refusedImport(root, 'a uid in two tables', acrossTables, 'invalid_data', /given twice/);
  const withSubtitle = (l: any) =>
    l.schema?.properties?.title
      ? { ...l, schema: { ...l.schema, properties: { ...l.schema.properties, subtitle: str } } }
      : l;
  const noId = resealed(pkg, 'no-x-id', { 'catalog.ndjson': (ls) => ls.map(withSubtitle) });
  await refusedImport(root, 'a node without x-id', noId, 'invalid_data', /x-id on every node/);
  const described = (l: any) =>
    l.name === 'builtin:File' ? { ...l, schema: { ...l.schema, description: 'edited' } } : l;
  const otherBuiltin = resealed(pkg, 'other-builtin', { 'catalog.ndjson': (ls) => ls.map(described) });
  await refusedImport(root, 'another built-in document', otherBuiltin, 'upgrade_required', /builtin:File/);

  const sized = (x: any) =>
    x.id === 'war-and-peace' ? { ...x, data: { ...x.data, cover: { ...x.data.cover, size: 6 } } } : x;
  const resized = resealed(pkg, 'resized', {
    [BOOKS]: (ls) => ls.map(sized),
    'files.ndjson': (ls) => ls.map((f) => (f.size === 5 ? { ...f, size: 6 } : f)),
  });
  await root.createProject('resized');
  const copy = await root.project('resized');
  await copy.import('main', resized.dir, resized.digest);
  assert.equal(
    ((await copy.get(draft, 'books', 'war-and-peace'))!.data as any).cover.status,
    'pending',
    'shared by id alone',
  );

  await q(
    `update ver set data = jsonb_set(data, '{pages}', '9007199254740993') where id = 'war-and-peace' and seq = $1`,
    [released],
  );
  await assert.rejects(
    shop.export({ rev: released }, `${dir}-big-number`),
    { code: 'unsupported' },
    'a number JavaScript cannot hold',
  );
});

// Regression and feature tests (counted apart): package format 3, to the end of the file.
void test('a package of the format before kinds (format 2) is refused at its header, nothing imported', async () => {
  const root = await engine();
  await root.createProject('library', { tables: { authors: obj({ name: str }) } });
  const library: any = await root.project('library');
  await library.put('main', 'authors', 'tolstoy', { name: 'Leo Tolstoy' });
  const { rev } = await library.commit('main');
  const dir = join(tmpdir(), `revisium-special-${process.pid}-library`);
  await library.export({ rev }, dir);
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const text = JSON.stringify({ ...manifest, version: 2 }, null, 2);
  writeFileSync(join(dir, 'manifest.json'), text);
  await refusedImport(root, 'a package of format 2', { dir, digest: sha(text) }, 'unsupported', /revisium.export 2/);
});

// The package is read whole before the target is checked: a manifest without parts fails the import as a package
// error even into a Draft with changes, which alone would be refused invalid_state.
void test('a manifest without parts is refused before the Draft with changes is', async () => {
  const root = await engine();
  await root.createProject('partless', { tables: { authors: obj({ name: str }) } });
  const source = await root.project('partless');
  await source.put('main', 'authors', 'tolstoy', { name: 'Leo Tolstoy' });
  const { rev } = await source.commit('main');
  const dir = join(tmpdir(), `revisium-special-${process.pid}-partless`);
  await source.export({ rev }, dir);
  const { parts: _, ...manifest } = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const text = JSON.stringify(manifest, null, 2);
  writeFileSync(join(dir, 'manifest.json'), text);
  await source.put('main', 'authors', 'pushkin', { name: 'Alexander Pushkin' });
  await assert.rejects(source.apply('main', dir, sha(text)), (x: Error & { code?: string }) => {
    assert.notEqual(x.code, 'invalid_state');
    assert.ok(x instanceof TypeError, String(x));
    return true;
  });
});
