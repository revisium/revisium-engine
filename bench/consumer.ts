// The engine as a clean consumer gets it: the package built (`pnpm run build`: dist/) and packed (`npm pack`), the
// tarball installed in a fresh project (CONSUMER, default a folder in the OS temp dir; its own node_modules from the
// registry, `@revisium/formula` too), the consumer's program typechecked by tsc (strict, NodeNext, the package's
// declarations checked too) and run against DATABASE_URL (made if missing, reset before each program). Nothing is published. Not a test, not counted.
// Usage: pnpm run consumer
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DB, ensureDatabase } from './shared.ts';

const ENGINE = fileURLToPath(new URL('../', import.meta.url));
const BIN = fileURLToPath(new URL('../node_modules/.bin/', import.meta.url)); // the repository's tsc and tsx
const HOME = process.env.CONSUMER ?? join(tmpdir(), 'revisium-engine-consumer');
const PACK = join(HOME, 'pack'),
  APP = join(HOME, 'app');
const sh = (cmd: string, args: string[], cwd: string, env = {}) =>
  execFileSync(cmd, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', stdio: 'pipe' });

// The consumer's program: everything from the one entry, a builder table with a formula, its inferred row type, the
// shipped plugins and the audit module as the opaque `Plugin` and `Recorder`, the handles typed by both, one engine run.
const MAIN = `import create, {
  audit,
  EngineError,
  files,
  fieldRefs,
  formulas,
  links,
  s,
  system,
  tableRefs,
  type AuditAdmin,
  type AuditApi,
  type At,
  type Engine,
  type FilesAdmin,
  type FilesApi,
  type LinksApi,
  type Plugin,
  type Recorder,
  type SchemaTable,
} from '@revisium/engine';
// @ts-expect-error one entry: the folders are not exported
import type { links as deep } from '@revisium/engine/plugins';

const items: SchemaTable<{ price: number; qty: number; readonly total: number }> = s.table({ price: s.number(), qty: s.integer(), total: s.number().formula('price * qty') });
type Item = s.Infer<typeof items>;
const draft: At = { branch: 'main', at: 'draft' };
const plugins = [links, tableRefs, fieldRefs, formulas, files, system] as const;
// @ts-expect-error price is a number
const wrong: Item = { price: 'two', qty: 3, total: 0 };
const api: keyof (LinksApi & FilesApi) = 'upload';
// The handles hold the methods of the plugins given, and only those.
const bare = () => create('', [system]);
const given: readonly Plugin[] = plugins;
const recorder = audit({ level: 'admin' });
const opaque: Recorder = recorder;
// @ts-expect-error no links plugin: no backlinks
type NoLinks = ReturnType<typeof bare>['backlinks'];
// @ts-expect-error no files plugin: no freed on the root
type NoFreed = ReturnType<typeof bare>['freed'];
// @ts-expect-error no audit option: no audit member
type NoAudit = ReturnType<typeof bare>['audit'];

const e: Engine<LinksApi & FilesApi & { audit: AuditApi }, FilesAdmin & { audit: AuditAdmin }> = create(
  process.env.DATABASE_URL!,
  plugins,
  { audit: recorder },
);
type Shop = Awaited<ReturnType<typeof e.project>>;
// @ts-expect-error the root's only: freed
type ShopFreed = Shop['freed'];
// @ts-expect-error the root's only: the audit settings
type ShopLevel = Shop['audit']['setLevel'];
try {
  await e.reset();
  await e.createProject('shop', { tables: { items: items.schema } });
  const shop = await e.project('shop');
  const { version } = await shop.put('main', 'items', 'i1', { price: 2, qty: 3, total: 0 });
  const row = (await shop.get(draft, 'items', 'i1'))!;
  const { items: listed } = await shop.backlinks(draft, 'items', 'i1');
  const refused = await shop.get(draft, 'nothing', 'x').catch((x: unknown) => x);
  const { rev } = await shop.commit('main');
  const level = await e.audit.level();
  const editors = await shop.audit.editors(draft);
  const freed = await e.freed();
  console.log(JSON.stringify({
    total: (row.data as Item).total,
    version: row.version === version,
    committed: typeof rev,
    refused: refused instanceof EngineError && refused.code,
    typed: [wrong.qty, api, given.length, typeof opaque],
    listed: listed.length,
    level,
    editors: editors.items.length,
    freed,
  }));
} finally {
  await e.close();
}
`;
// Names the root does not export (the plugin-authoring and store surface; the builder's types before their `Schema*` names): each
// import must fail, so the surface cannot grow back unnoticed (an import that compiles is an unused directive, an error).
const DROPPED = [
  'fields',
  'nodes',
  'rewith',
  'get',
  'set',
  'map',
  'pointer',
  'plain',
  'followOps',
  'EMPTY',
  'FIRST_N',
  'CATALOG',
  'LIMIT',
  'pageOf',
  'SYS',
  'COLUMN',
  'projected',
  'Kind',
  'Ctx',
  'Node',
  'Moved',
  'ReadEdge',
  'Shown',
  'KeywordField',
  'PluginTable',
  'PluginEvent',
  'CallInfo',
  'Fact',
  'Queue',
  'Event',
  'Field',
  'Table',
  'Def',
  'Use',
  'Editor',
  'Obj',
  'File',
  'FileValue',
  'Q',
  'Point',
  'Storage',
  'Own',
  'Job',
];
const DROPPED_TS = DROPPED.map(
  (n) => `// @ts-expect-error not exported\nimport type { ${n} as _${n} } from '@revisium/engine';\n`,
).join('');
// The examples of the page on the audit module and of the files plugin's README, and the guide pages' that use the root's own methods: each as a
// module of its own, its import from the package's name; a guide example gets the guide's opening names.
const PAGES = [
  'docs/architecture/audit.md',
  'src/extensions/plugins/files/README.md',
  'docs/GUIDE.md',
  'docs/GUIDE-schemas.md',
  'docs/GUIDE-versions.md',
];
const OPENING = `import { create, links, tableRefs, fieldRefs, formulas, files, system, type At } from '@revisium/engine';
declare const url: string, rev: string;
const plugins = [links, tableRefs, fieldRefs, formulas, files, system] as const;
const draft: At = { branch: 'main', at: 'draft' };
const head: At = { branch: 'main', at: 'head' };
`;
const OPENED = `const engine = create(url, plugins);\nconst shop = await engine.project('shop');\n`;
// A page's TypeScript examples, their import from the package's name; with `from` and `to`, only those of that section.
function blocksOf(page: string, from?: string, to?: string): string[] {
  let text = readFileSync(join(ENGINE, page), 'utf8');
  if (from && to) text = text.slice(text.indexOf(`\n${from}\n`), text.indexOf(`\n${to}\n`));
  return [...text.matchAll(/^```ts\n([\s\S]*?)^```/gm)].map((m) => m[1]);
}
function examples(): string[] {
  const out: string[] = [];
  for (const page of PAGES) {
    const blocks = blocksOf(page);
    const guide = page.startsWith('docs/GUIDE');
    for (const code of guide ? blocks.filter((b) => /\.audit\.|\.freed\(/.test(b)) : blocks) {
      const file = `example${out.length}.ts`;
      writeFileSync(join(APP, file), guide ? OPENING + (/const engine\b/.test(code) ? '' : OPENED) + code : code);
      out.push(file);
    }
  }
  return out;
}
// The README's example as a program of its own (its import from the package's name), with a trailer that prints its key
// values; it compiles as written, with no casts, and runs on a reset database, so an API change that breaks it fails.
const README_CHECK = `
const exported = (await import('node:fs')).readdirSync('./shop-export');
console.log(JSON.stringify({
  lamp: lamp?.data,
  dear: dear.items.map((r) => r.id),
  found: found.items.map((h) => [h.table, h.id]),
  first: first.message,
  old: old?.data,
  merged: merged.result,
  ops: dry.result?.ops.map((o) => o.op),
  changed: dry.result?.changed,
  bulb: bulb?.data,
  history: changes.items.map((i) => [i.kind, i.changedFields ?? []]),
  blame: [blame?.writer?.by, blame?.writer?.op, blame?.revision?.by, blame?.revision?.message],
  digest: /^sha256:[0-9a-f]{64}$/.test(digest),
  exported: exported.includes('manifest.json'),
}));
`;
function readme(): string {
  const blocks = blocksOf('README.md');
  assert.equal(blocks.length, 1, 'the README has one example');
  writeFileSync(join(APP, 'readme.ts'), blocks[0] + README_CHECK);
  return 'readme.ts';
}
// The Guide's walkthrough as one program, in the order a reader follows it: GUIDE.md's Start (its close moved to the
// end), the tables of GUIDE-schemas.md, then every example of GUIDE.md's Rows and Queries, and a trailer that prints
// their key values. It compiles as written and runs on a reset database.
const GUIDE_CHECK = `
const { items: listedProducts } = await shop.list(draft, 'products');
const { items: listedCategories } = await shop.list(draft, 'categories');
console.log(JSON.stringify({
  total: (row?.data as Product).total,
  paged: [page.items.length, more],
  products: listedProducts.map((p) => [p.id, (p.data as Product).qty, (p.data as Product).total, (p.data as Product).tags]),
  categories: listedCategories.map((c) => c.id),
  first: first.items.map((p) => p.id),
  hits: hits.map((h) => [h.table, h.id]),
  tables: await shop.tables(draft),
  host: await shop.tables(draft, { host: true }),
}));
`;
function guide(): string {
  const [start] = blocksOf('docs/GUIDE.md', '## Start', '## Rows');
  const [opening, closing] = start.split('// ... on shutdown\n');
  assert.ok(closing, 'the Start example ends with its shutdown');
  const [tables] = blocksOf('docs/GUIDE-schemas.md', '## Schemas', '## Schema changes');
  const rows = blocksOf('docs/GUIDE.md', '## Rows', '## Jobs');
  assert.equal(rows.length, 7, 'the Rows and Queries sections have seven examples');
  writeFileSync(join(APP, 'guide.ts'), [opening, tables, ...rows, GUIDE_CHECK, closing].join('\n'));
  return 'guide.ts';
}
const TSCONFIG = {
  compilerOptions: {
    target: 'ES2023',
    module: 'NodeNext',
    moduleResolution: 'NodeNext',
    strict: true,
    noEmit: true,
    allowImportingTsExtensions: true,
    skipLibCheck: false,
  },
  include: ['main.ts', 'dropped.ts', 'example*.ts', 'readme.ts', 'guide.ts'],
};
const SHIPPED = [
  'package.json',
  'README.md',
  'LICENSE',
  'dist/index.js',
  'dist/index.d.ts',
  'dist/engine/foundation/types/index.d.ts',
  'dist/engine/data/indexes/store/tables.sql', // the base's DDL, read at run time
  'dist/engine/foundation/db/store/tables.sql',
  'dist/engine/foundation/db/store/schema.js',
  'dist/engine/versioning/call-context/store/tables.sql',
  'dist/engine/versioning/versions/store/tables.sql',
  'dist/engine/versioning/branches/store/tables.sql',
  'dist/extensions/contract.js',
  'dist/extensions/plugins/formulas/index.js',
  'dist/extensions/plugins/files/store/schema.sql', // the files plugin's DDL, read at run time
  'dist/schema-builder/index.js',
  'dist/extensions/audit/store/schema.sql',
];

function pack(): string {
  rmSync(HOME, { recursive: true, force: true });
  mkdirSync(PACK, { recursive: true });
  sh('pnpm', ['run', 'build'], ENGINE);
  const [packed] = JSON.parse(sh('npm', ['pack', '--json', '--pack-destination', PACK], ENGINE));
  const paths: string[] = packed.files.map((f: { path: string }) => f.path);
  for (const p of SHIPPED) assert.ok(paths.includes(p), `not shipped: ${p}`);
  const leaked = paths.filter(
    (p) => !['package.json', 'README.md', 'LICENSE'].includes(p) && !/^dist\/.+\.(js|d\.ts|sql)$/.test(p),
  );
  assert.deepEqual(leaked, [], 'only dist (code, declarations, schema.sql), README and LICENSE are shipped');
  return join(
    PACK,
    readdirSync(PACK).find((f) => f.endsWith('.tgz'))!,
  );
}

function install(tarball: string) {
  mkdirSync(APP, { recursive: true });
  const manifest = {
    name: 'revisium-engine-consumer',
    private: true,
    type: 'module',
    dependencies: { '@revisium/engine': `file:${tarball}` },
    devDependencies: { '@types/node': '^22.0.0' },
  };
  writeFileSync(join(APP, 'package.json'), JSON.stringify(manifest, null, 2));
  sh('npm', ['install', '--no-audit', '--no-fund'], APP);
  const installed = realpathSync(join(APP, 'node_modules/@revisium/engine'));
  assert.ok(!installed.startsWith(ENGINE), 'an installed copy, not a link to the source');
}

function typecheck() {
  writeFileSync(join(APP, 'tsconfig.json'), JSON.stringify(TSCONFIG, null, 2));
  writeFileSync(join(APP, 'main.ts'), MAIN);
  writeFileSync(join(APP, 'dropped.ts'), DROPPED_TS);
  assert.equal(examples().length, 4, "the audit and files pages, the guide's retention and audit");
  readme();
  guide();
  sh(join(BIN, 'tsc'), ['-p', 'tsconfig.json'], APP);
}

function runs() {
  const out = onReset('main.ts');
  const expected = {
    total: 6,
    version: true,
    committed: 'string',
    refused: 'not_found',
    typed: [3, 'upload', 6, 'object'],
    listed: 0,
    level: 'admin',
    editors: 0, // edits are kept at level edits only
    freed: [],
  };
  assert.deepEqual(out, expected);
}

// A program of the app run on a reset database: its last line of output, parsed.
function onReset(file: string): unknown {
  const reset = `import { create } from '@revisium/engine';\nconst e = create(process.env.DATABASE_URL!);\nawait e.reset();\nawait e.close();\n`;
  writeFileSync(join(APP, 'reset.ts'), reset);
  sh(join(BIN, 'tsx'), ['reset.ts'], APP, { DATABASE_URL: DB });
  return JSON.parse(sh(join(BIN, 'tsx'), [file], APP, { DATABASE_URL: DB }).trim().split('\n').at(-1)!);
}

// The README's example on a reset database: the values its comments show.
function readmeRuns() {
  const out = onReset('readme.ts');
  const lighting = { title: 'Desk lamp', category: 'lighting' };
  const expected = {
    lamp: { ...lighting, price: 20, qty: 3, total: 60 },
    dear: ['lamp', 'bulb'],
    found: [['products', 'bulb']],
    first: 'First prices',
    old: { ...lighting, price: 20, qty: 3, total: 60 },
    merged: { changes: 1 },
    ops: ['move', 'add'],
    changed: [2, 2],
    bulb: { title: 'LED bulb', category: 'lighting', price: 3, stock: 10, total: 30, sku: '' },
    history: [
      ['changed', [['qty'], ['sku'], ['stock']]],
      ['changed', [['price'], ['total']]],
      ['added', []],
    ],
    blame: [{ id: 'bob' }, 'merge', { id: 'ann' }, 'Stock and SKU'],
    digest: true,
    exported: true,
  };
  assert.deepEqual(out, expected);
}

// The Guide's walkthrough on a reset database: the values its comments show.
function guideRuns() {
  const expected = {
    total: 2997,
    paged: [1, null],
    products: [
      ['p2', 1, 20, ['sale']],
      ['phone-15', 1, 999, []],
    ],
    categories: ['phones', 'tablets'],
    first: ['p2'],
    hits: [['products', 'phone-15']],
    tables: ['categories', 'customers', 'products'],
    host: ['categories', 'customers', 'host:views', 'products'],
  };
  assert.deepEqual(onReset('guide.ts'), expected);
}

// The values the entry exports (types aside): the whole public surface at run time.
const VALUES = [
  'EngineError',
  'audit',
  'create',
  'default',
  'fieldRefs',
  'files',
  'formulas',
  'links',
  's',
  'system',
  'tableRefs',
];
// Importing the entry sets nothing up: with no database it loads, lists its values and the process ends by itself.
function importsOnly() {
  writeFileSync(
    join(APP, 'only.ts'),
    `import * as engine from '@revisium/engine';\nconsole.log(JSON.stringify(Object.keys(engine)));\n`,
  );
  const out = execFileSync(join(BIN, 'tsx'), ['only.ts'], {
    cwd: APP,
    encoding: 'utf8',
    timeout: 30_000,
    env: { PATH: process.env.PATH },
  });
  assert.deepEqual(JSON.parse(out.trim().split('\n').at(-1)!).sort(), [...VALUES].sort());
}

// A deep import fails: the package exports only its root.
function deepRefused() {
  for (const path of [
    'extensions',
    'schema-builder',
    'extensions/audit',
    'index.ts',
    'extensions/contract.ts',
    'dist/index.js',
    'src/index.ts',
  ]) {
    const run = () =>
      sh(process.execPath, ['--input-type=module', '-e', `await import('@revisium/engine/${path}')`], APP);
    assert.throws(run, (x: { stderr?: string }) => /ERR_PACKAGE_PATH_NOT_EXPORTED/.test(x.stderr ?? ''), path);
  }
}

let tarball = '';
const steps: [string, () => void][] = [
  [
    'build and npm pack: dist (the entry, the code, its declarations and schema.sql), README and LICENSE only',
    () => {
      tarball = pack();
    },
  ],
  ['a fresh project installs the tarball (the registry for the rest)', () => install(tarball)],
  [
    'tsc compiles the consumer, the doc examples, the README example and the Guide walkthrough: all from the root, s.Infer types a row, a handle holds its plugins and audit only, dropped names fail',
    typecheck,
  ],
  ['the consumer runs: createProject with a formula table, put, get, backlinks, a refusal, commit, audit, freed', runs],
  [
    "the README's example runs: engine, project, schemas, rows, queries, commit, an old revision, fork and merge, a migration, history and blame, export",
    readmeRuns,
  ],
  [
    "the Guide's walkthrough runs in order: start, the schemas, rows, versions and expect, patch, many rows, copy, batch, queries, host tables, indexes",
    guideRuns,
  ],
  ['importing the root sets nothing up: no database, its values listed, the process ends', importsOnly],
  ['a deep import fails: ERR_PACKAGE_PATH_NOT_EXPORTED for the folders and files', deepRefused],
];
await ensureDatabase();
const started = Date.now();
for (const [what, step] of steps) {
  const t = Date.now();
  step();
  console.log(`ok   ${what} (${Date.now() - t} ms)`);
}
console.log(`consumer: all ok in ${((Date.now() - started) / 1000).toFixed(1)} s`);
