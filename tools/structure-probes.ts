// Usage: pnpm exec tsx tools/structure-probes.ts
// Proves the module gate (.dependency-cruiser.cjs over tools/modules.json, with the known violations) is not green by
// accident: each probe copies src/ and the gate's files to a scratch folder, adds one import, file or manifest entry,
// runs the gate there and expects it to refuse with the named rule, or to pass. The sources are not changed.
import { spawn } from 'node:child_process';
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
// expect: 'pass', or a text the refusal shows (a rule name or the manifest's error).
type Probe = { name: string; expect: string; change: (dir: string, manifest: Manifest) => void };

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DEPCRUISE = join(ROOT, 'node_modules/.bin/depcruise');
const GATE_FILES = ['.dependency-cruiser.cjs', '.dependency-cruiser-known-violations.json', 'tsconfig.json'];
const { groups } = JSON.parse(readFileSync(join(ROOT, 'tools/modules.json'), 'utf8')) as Manifest;
const LOWEST = groups[0];

const addImport = (dir: string, file: string, spec: string) => appendFileSync(join(dir, file), `\nimport '${spec}';\n`);
const addFile = (dir: string, file: string, text: string) => writeFileSync(join(dir, file), text);
// A folder module `zz` of the operations group, with its entry and one inner file.
const folderModule = (dir: string, m: Manifest) => {
  m.modules.zz = { group: 'operations', allow: ['types'], dir: 'engine/zz' };
  mkdirSync(join(dir, 'src/engine/zz'));
  addFile(dir, 'src/engine/zz/index.ts', "export { zz } from './inner.ts';\n");
  addFile(dir, 'src/engine/zz/inner.ts', 'export const zz = 1;\n');
  addImport(dir, 'src/engine/api/create.ts', '../zz/index.ts');
};

const PROBES: Probe[] = [
  { name: 'today', expect: 'pass', change: () => {} },
  {
    name: 'a forbidden edge',
    expect: 'kit-imports-only-its-list',
    change: (d) => addImport(d, 'src/engine/kit/page.ts', '../store/tx.ts'),
  },
  {
    name: 'a cycle',
    expect: 'no-cycle',
    change: (d) => addImport(d, 'src/engine/store/fragments.ts', './versions.ts'),
  },
  {
    name: 'an import of a higher group',
    expect: `${LOWEST}-never-imports-a-higher-group`,
    change: (d) => addImport(d, 'src/engine/kit/page.ts', '../jobs/control.ts'),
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
    change: (d) => addImport(d, 'src/engine/kit/page.ts', './nope.ts'),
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
    expect: 'unassigned-file',
    change: (d) => {
      addFile(d, 'src/engine/kit/extra.ts', 'export const extra = 1;\n');
      addImport(d, 'src/engine/kit/page.ts', './extra.ts');
    },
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
];

function scratchCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), 'structure-probe-'));
  cpSync(join(ROOT, 'src'), join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'tools'));
  cpSync(join(ROOT, 'tools/modules.json'), join(dir, 'tools/modules.json'));
  for (const f of GATE_FILES) cpSync(join(ROOT, f), join(dir, f));
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
  return dir;
}

function gate(dir: string): Promise<{ code: number | null; out: string }> {
  return new Promise((done) => {
    const child = spawn(DEPCRUISE, ['src', '--ignore-known', '--output-type', 'err'], { cwd: dir });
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
    const { code, out } = await gate(dir);
    const refused = code !== 0 && out.includes(probe.expect);
    const right = probe.expect === 'pass' ? code === 0 : refused;
    const seen = probe.expect === 'pass' ? `exit ${code}` : `exit ${code}, refused by ${probe.expect}`;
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
