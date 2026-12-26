// Usage: pnpm exec tsx tools/structure-probes.ts
// Proves the module gate (tools/structure.ts: .dependency-cruiser.cjs over tools/modules.json, with the known
// violations) is not green by accident: each probe copies src/, test/ and the gate's files to a scratch folder, adds one
// import, file or manifest entry, runs the gate there and expects it to refuse with the named rule or message, or to
// pass. The sources are not changed.
import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

type Manifest = {
  groups: string[];
  modules: Record<string, { group?: string; allow: string[]; files?: string[]; dir?: string }>;
};
// expect: 'pass', or a text the refusal shows (a rule name or the manifest's error). args: the gate's arguments; base:
// its STRUCTURE_BASE (default none).
type Probe = {
  name: string;
  expect: string;
  change: (dir: string, manifest: Manifest) => void;
  args?: string[];
  base?: string;
};

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const TSX = join(ROOT, 'node_modules/.bin/tsx');
const GATE_FILES = [
  '.dependency-cruiser.cjs',
  '.dependency-cruiser-known-violations.json',
  'tsconfig.json',
  'package.json',
  'tools/modules.json',
  'tools/structure.ts',
];
const { groups } = JSON.parse(readFileSync(join(ROOT, 'tools/modules.json'), 'utf8')) as Manifest;
const LOWEST = groups[0];

const addImport = (dir: string, file: string, spec: string) => appendFileSync(join(dir, file), `\nimport '${spec}';\n`);
const addCode = (dir: string, file: string, code: string) => appendFileSync(join(dir, file), `\n${code}\n`);
const addFile = (dir: string, file: string, text: string) => {
  mkdirSync(join(dir, file, '..'), { recursive: true });
  writeFileSync(join(dir, file), text);
};
// A folder module `zz` of the operations group, with its entry and one inner file, that `api` may import.
const folderModule = (dir: string, m: Manifest) => {
  m.modules.zz = { group: 'operations', allow: ['types'], dir: 'engine/zz' };
  m.modules.api.allow.push('zz');
  addFile(dir, 'src/engine/zz/index.ts', "export { zz } from './inner.ts';\n");
  addFile(dir, 'src/engine/zz/inner.ts', 'export const zz = 1;\n');
  addImport(dir, 'src/engine/api/create.ts', '../zz/index.ts');
};
// The scratch copy as a repository whose one commit is the reference the known violations are held to.
const committed = (dir: string) => {
  const git = (...args: string[]) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  git('add', '-A');
  git('-c', 'user.name=probe', '-c', 'user.email=probe@localhost', 'commit', '-qm', 'reference');
};
const PAGE = 'src/engine/kit/page.ts';

const PROBES: Probe[] = [
  { name: 'today', expect: 'pass', change: () => {} },
  {
    name: 'a forbidden edge',
    expect: 'kit-imports-only-its-list',
    change: (d) => addImport(d, PAGE, '../store/tx.ts'),
  },
  {
    name: 'a runtime re-export beside a known type-only import of the same file',
    expect: 'new: kit-imports-only-its-list src/engine/kit/page.ts -> src/engine/contract/types.ts (value)',
    change: (d) => addCode(d, PAGE, "export { EngineError } from '../contract/types.ts';"),
  },
  {
    name: 'a forbidden edge with the known violations regenerated',
    expect: 'kit-imports-only-its-list kit -> db (value): 1, was 0',
    change: (d) => {
      committed(d);
      addImport(d, PAGE, '../store/tx.ts');
      rmSync(join(d, '.dependency-cruiser-known-violations.json'));
      spawnSync(TSX, ['tools/structure.ts', '--update'], { cwd: d, env: { ...process.env, STRUCTURE_BASE: 'none' } });
    },
    base: 'HEAD',
  },
  {
    name: 'an update that adds a known violation',
    expect: 'refused: the known violations would grow',
    change: (d) => addImport(d, PAGE, '../store/tx.ts'),
    args: ['--update'],
  },
  {
    name: 'a cycle',
    expect: 'no-cycle',
    change: (d) => addImport(d, 'src/engine/store/fragments.ts', './versions.ts'),
  },
  {
    name: 'an import of a higher group',
    expect: `${LOWEST}-never-imports-a-higher-group`,
    change: (d) => addImport(d, PAGE, '../jobs/control.ts'),
  },
  {
    name: 'an import of a higher layer folder',
    expect: 'layers-never-import-upward',
    change: (d) => addImport(d, 'src/engine/store/versions.ts', '../api/requests.ts'),
  },
  { name: 'an import through a module entry', expect: 'pass', change: folderModule },
  {
    name: 'a deep import',
    expect: 'only-through-the-entry',
    change: (d, m) => {
      folderModule(d, m);
      addImport(d, 'src/engine/api/admin.ts', '../zz/inner.ts');
    },
  },
  {
    name: 'an import that does not resolve',
    expect: 'not-resolved',
    change: (d) => addImport(d, PAGE, './nope.ts'),
  },
  {
    name: 'a literal dynamic import',
    expect: 'kit-imports-only-its-list',
    change: (d) => addCode(d, PAGE, "export const load = () => import('../store/tx.ts');"),
  },
  {
    name: 'a computed dynamic import',
    expect: 'literal-dynamic-imports',
    change: (d) => addCode(d, PAGE, "const p = '../store/tx.ts';\nexport const load = () => import(p);"),
  },
  {
    name: 'an unused file',
    expect: 'not-reachable-from-an-entry',
    change: (d, m) => {
      addFile(d, 'src/engine/kit/unused.ts', 'export const unused = 1;\n');
      m.modules.kit.files!.push('engine/kit/unused.ts');
    },
  },
  {
    name: 'a file missing from the manifest',
    expect: 'src/engine/kit/extra.ts is in no module',
    change: (d) => {
      addFile(d, 'src/engine/kit/extra.ts', 'export const extra = 1;\n');
      addImport(d, PAGE, './extra.ts');
    },
  },
  {
    name: 'an .mts file missing from the manifest',
    expect: 'src/engine/kit/extra.mts is in no module',
    change: (d) => addFile(d, 'src/engine/kit/extra.mts', 'export const extra = 1;\n'),
  },
  {
    name: 'a file in two modules',
    expect: 'src/index.ts is in more than one module: api, root',
    change: (_, m) => m.modules.api.files!.push('index.ts'),
  },
  {
    name: 'a manifest path with no file',
    expect: 'kit lists engine/kit/nope.ts, no such file',
    change: (_, m) => m.modules.kit.files!.push('engine/kit/nope.ts'),
  },
  {
    name: 'a manifest listing a module of a higher group',
    expect: `kit (${LOWEST}) lists rows (data)`,
    change: (_, m) => m.modules.kit.allow.push('rows'),
  },
  {
    name: 'a manifest whose lists form a cycle',
    expect: 'modules.json: cycle',
    change: (_, m) => {
      m.modules.kit.allow.push('types');
      m.modules.types.allow.push('kit');
    },
  },
  {
    name: 'a manifest whose lists form a cycle through the package entry',
    expect: 'modules.json: cycle',
    change: (_, m) => m.modules.authoring.allow.push('root'),
  },
  {
    name: 'a manifest with a wildcard',
    expect: 'root lists unknown *',
    change: (_, m) => m.modules.root.allow.push('*'),
  },
  {
    name: 'a suite importing the package',
    expect: 'pass',
    change: (d) => addFile(d, 'test/zz.test.ts', "import { create } from '@revisium/engine';\nvoid create;\n"),
  },
  {
    name: 'a suite reaching an internal through a helper outside test/',
    expect: 'suites-use-the-public-entry bench/zz-helper.ts -> src/engine/kit/page.ts',
    change: (d) => {
      addFile(d, 'bench/zz-helper.ts', "export { pageOf } from '../src/engine/kit/page.ts';\n");
      addFile(d, 'test/zz.test.ts', "import { pageOf } from '../bench/zz-helper.ts';\nvoid pageOf;\n");
    },
  },
];

function scratchCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), 'structure-probe-'));
  cpSync(join(ROOT, 'src'), join(dir, 'src'), { recursive: true });
  cpSync(join(ROOT, 'test'), join(dir, 'test'), { recursive: true });
  mkdirSync(join(dir, 'tools'));
  for (const f of GATE_FILES) cpSync(join(ROOT, f), join(dir, f));
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
  return dir;
}

function gate(dir: string, args: string[], base: string): Promise<{ code: number | null; out: string }> {
  return new Promise((done) => {
    const child = spawn(TSX, ['tools/structure.ts', ...args], {
      cwd: dir,
      env: { ...process.env, STRUCTURE_BASE: base },
    });
    const out: Buffer[] = [];
    child.stdout.on('data', (b: Buffer) => out.push(b));
    child.stderr.on('data', (b: Buffer) => out.push(b));
    child.on('close', (code) => done({ code, out: Buffer.concat(out).toString() }));
  });
}

async function run(probe: Probe): Promise<string> {
  const dir = scratchCopy();
  try {
    const manifestFile = join(dir, 'tools/modules.json');
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as Manifest;
    probe.change(dir, manifest);
    writeFileSync(manifestFile, JSON.stringify(manifest));
    const { code, out } = await gate(dir, probe.args ?? [], probe.base ?? 'none');
    const refused = code !== 0 && out.includes(probe.expect);
    const right = probe.expect === 'pass' ? code === 0 : refused;
    const seen = probe.expect === 'pass' ? `exit ${code}` : `exit ${code}, refused: ${probe.expect}`;
    return right
      ? `ok    ${probe.name}: ${seen}`
      : `WRONG ${probe.name}: expected ${probe.expect}, got exit ${code}\n${out}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const results = await Promise.all(PROBES.map(run));
for (const r of results) console.log(r);
const wrong = results.filter((r) => r.startsWith('WRONG')).length;
console.log(`structure probes: ${results.length - wrong}/${results.length} as expected`);
process.exitCode = wrong ? 1 : 0;
