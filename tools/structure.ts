// Usage: pnpm run check:structure [-- --update]
// The module gate: dependency-cruiser over src/ and test/ with the rules of .dependency-cruiser.cjs, and a dynamic
// import in src/ or test/ whose specifier is not a literal (the graph cannot see it). Each violation is one dependency
// of a file, with its kind (type-only or not), so a known type-only import never covers a new runtime one. The gate
// passes when the violations are exactly the known ones (.dependency-cruiser-known-violations.json) and the known ones
// are, module pair by module pair, no more than those at the reference: the merge base with STRUCTURE_BASE (default
// origin/next; `none`, or a ref of zeros, skips it). So the list only shrinks, and a change cannot regenerate it to let a
// new import in. --update writes the list from the current violations, refused when it grows (the first list is written
// as it is).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

type Violation = {
  type: string;
  from: string;
  to: string;
  dependencyTypes?: string[];
  rule: { severity: string; name: string };
};
type Cruise = {
  modules: {
    source: string;
    dependencies: { resolved: string; dependencyTypes: string[]; rules?: Violation['rule'][] }[];
  }[];
  summary: { violations: Violation[] };
};
type Manifest = { modules: Record<string, { files?: string[]; dir?: string }> };

const BASELINE = '.dependency-cruiser-known-violations.json';
const update = process.argv.includes('--update');

const kind = (v: Violation) => (v.dependencyTypes?.includes('type-only') ? 'type' : 'value');
const key = (v: Violation) => `${v.rule.name} ${v.from} -> ${v.to} (${kind(v)})`;

// The current violations: one per dependency record and rule, so two imports of one pair (a type and a value) are two.
function cruise(): Violation[] {
  const run = spawnSync('node_modules/.bin/depcruise', ['src', 'test', '--output-type', 'json'], {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  let result: Cruise;
  try {
    result = JSON.parse(run.stdout);
  } catch {
    console.log(run.stderr || run.stdout);
    console.log('STRUCTURE GATE FAILED: dependency-cruiser did not run');
    process.exit(1);
  }
  const out = new Map<string, Violation>();
  for (const m of result.modules) {
    for (const d of m.dependencies) {
      for (const r of d.rules ?? []) {
        const v = { type: 'dependency', from: m.source, to: d.resolved, dependencyTypes: d.dependencyTypes, rule: r };
        out.set(key(v), v);
      }
    }
  }
  for (const v of result.summary.violations) {
    if (v.type !== 'dependency' && v.type !== 'cycle') out.set(key(v), v);
  }
  return [...out.values()].sort((a, b) => key(a).localeCompare(key(b)));
}

// Dynamic imports whose specifier is computed: refused, never known.
function computedImports(): string[] {
  const files = ['src', 'test'].flatMap((d) =>
    readdirSync(d, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && /\.[cm]?ts$/.test(f.name) && !f.parentPath.includes('failures'))
      .map((f) => join(f.parentPath, f.name)),
  );
  return files.flatMap((file) => {
    const found: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const [arg] = node.arguments;
        if (!arg || !(ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
          found.push(`literal-dynamic-imports ${file}: import(${arg?.getText() ?? ''})`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true));
    return found;
  });
}

// Known violations counted by rule, module pair and kind (a file outside src/ is its own pair end), by a manifest.
function byPair(list: Violation[], manifest: Manifest): Map<string, number> {
  const owner = (path: string) => {
    if (!path.startsWith('src/')) return path;
    const p = path.slice(4);
    const hit = Object.entries(manifest.modules).find(
      ([, m]) => m.files?.includes(p) || (m.dir && p.startsWith(`${m.dir}/`)),
    );
    return hit ? hit[0] : path;
  };
  const counts = new Map<string, number>();
  for (const v of list) {
    const k = `${v.rule.name} ${owner(v.from)} -> ${owner(v.to)} (${kind(v)})`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

function growth(now: Map<string, number>, before: Map<string, number>): string[] {
  return [...now].filter(([k, n]) => n > (before.get(k) ?? 0)).map(([k, n]) => `${k}: ${n}, was ${before.get(k) ?? 0}`);
}

const git = (...args: string[]) => spawnSync('git', args, { encoding: 'utf8' });

// The baseline and manifest at the merge base with the reference, or why there is none.
function reference(): { list: Violation[]; manifest: Manifest; at: string } | string {
  const given = process.env.STRUCTURE_BASE;
  if (given === 'none' || (given !== undefined && /^0*$/.test(given))) return 'no reference (STRUCTURE_BASE)';
  const ref = given || 'origin/next';
  const base = git('merge-base', 'HEAD', ref);
  if (base.status !== 0) {
    if (given) {
      console.log(`STRUCTURE GATE FAILED: no merge base with ${ref}`);
      process.exit(1);
    }
    return `no reference (${ref} not found)`;
  }
  const at = base.stdout.trim();
  const list = git('show', `${at}:${BASELINE}`);
  const manifest = git('show', `${at}:tools/modules.json`);
  if (list.status !== 0 || manifest.status !== 0) return `no known violations at ${at.slice(0, 7)}`;
  return { list: JSON.parse(list.stdout), manifest: JSON.parse(manifest.stdout), at: at.slice(0, 7) };
}

const manifest: Manifest = JSON.parse(readFileSync('tools/modules.json', 'utf8'));
const current = cruise();
const computed = computedImports();
const known: Violation[] = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : [];
const problems: string[] = computed;

if (update) {
  const grown = existsSync(BASELINE) ? growth(byPair(current, manifest), byPair(known, manifest)) : [];
  if (grown.length) {
    console.log(`refused: the known violations would grow\n  ${grown.join('\n  ')}`);
    process.exit(1);
  }
  writeFileSync(BASELINE, `${JSON.stringify(current, null, 2)}\n`);
  console.log(`${BASELINE}: ${current.length} violations (was ${known.length})`);
}

const knownKeys = new Set((update ? current : known).map(key));
const currentKeys = new Set(current.map(key));
problems.push(...current.filter((v) => !knownKeys.has(key(v))).map((v) => `new: ${key(v)}`));
problems.push(
  ...[...knownKeys].filter((k) => !currentKeys.has(k)).map((k) => `fixed, still listed (run with --update): ${k}`),
);
const ref = reference();
if (typeof ref !== 'string') {
  const grown = growth(byPair(update ? current : known, manifest), byPair(ref.list, ref.manifest));
  problems.push(...grown.map((g) => `more than at ${ref.at}: ${g}`));
}
for (const p of problems) console.log(p);
const against = typeof ref === 'string' ? ref : `no more than at ${ref.at}`;
if (problems.length) {
  console.log(`STRUCTURE GATE FAILED: ${problems.length} problems`);
  process.exit(1);
}
console.log(`structure: ${current.length} violations, all known; ${against}`);
