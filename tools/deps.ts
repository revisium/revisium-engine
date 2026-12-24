// Usage: pnpm exec tsx tools/deps.ts <src dir> [--gate] [--gate-sql] [--tables <schema.sql>,…]
// The import graph of one package (relative imports only; `import type` and `{ type X }`-only imports are type edges).
// Reports: cycles of value edges, cycles including type edges, upward imports, `.query(` sites outside store/.
// --tables: the schema files of the core and of every owner of tables. For a package with
// its own store/schema.sql, the SQL text of its store/ (.sql files, string and template literals of .ts files) may name
// only its own tables and the core's storage contract (CONTRACT); any other known table name is reported. A word match,
// no SQL parsing.
// Layers by first folder: api → features → jobs → store; contract/ and kit/ are leaves every layer may import; a file
// outside src (the public types) counts as contract. Files at the root of src are not placed yet (until the steps that
// move them): they may import anything, and api, features and jobs may import them, but store, contract and kit may not.
// --gate: exit 1 on a cycle or an upward import;
// --gate-sql: also on a `.query(` outside store/ and on another owner's table named in store/.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';

type Edge = { from: string; to: string; typeOnly: boolean };

const RANK: Record<string, number> = { api: 4, features: 3, jobs: 2, store: 1, contract: 0, kit: 0 };
const LEAVES = ['contract', 'kit'];
const OUTSIDE = '(outside)';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && f.name.endsWith('.ts'))
    .map((f) => join(f.parentPath, f.name));
}

function importsOf(file: string): { spec: string; typeOnly: boolean }[] {
  const text = readFileSync(file, 'utf8');
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
  const out: { spec: string; typeOnly: boolean }[] = [];
  for (const statement of tree.statements) {
    if (ts.isImportDeclaration(statement)) {
      out.push({ spec: (statement.moduleSpecifier as ts.StringLiteral).text, typeOnly: isTypeOnlyImport(statement) });
    }
    if (ts.isExportDeclaration(statement) && statement.moduleSpecifier) {
      out.push({ spec: (statement.moduleSpecifier as ts.StringLiteral).text, typeOnly: isTypeOnlyExport(statement) });
    }
  }
  return out;
}

function isTypeOnlyImport(statement: ts.ImportDeclaration): boolean {
  const clause = statement.importClause;
  if (!clause) {
    return false;
  }
  if (clause.isTypeOnly) {
    return true;
  }
  const hasDefault = clause.name !== undefined;
  const bindings = clause.namedBindings;
  const allNamedAreTypes = !!bindings && ts.isNamedImports(bindings) && bindings.elements.every((e) => e.isTypeOnly);
  return !hasDefault && allNamedAreTypes;
}

function isTypeOnlyExport(statement: ts.ExportDeclaration): boolean {
  if (statement.isTypeOnly) {
    return true;
  }
  const clause = statement.exportClause;
  return !!clause && ts.isNamedExports(clause) && clause.elements.every((e) => e.isTypeOnly);
}

function layerOf(file: string): string | undefined {
  if (file === OUTSIDE) {
    return 'contract';
  }
  const first = file.split('/')[0];
  const isPlaced = file.includes('/') && first in RANK;
  return isPlaced ? first : undefined;
}

function isUpward(edge: Edge): boolean {
  const from = layerOf(edge.from);
  const to = layerOf(edge.to);
  if (from === undefined) {
    return false;
  }
  if (to === undefined) {
    return from === 'store' || LEAVES.includes(from);
  }
  if (LEAVES.includes(from)) {
    return !LEAVES.includes(to);
  }
  if (LEAVES.includes(to)) {
    return false;
  }
  const jobsImportsFeature = from === 'jobs' && to === 'features';
  return RANK[to] > RANK[from] || jobsImportsFeature;
}

// Strongly connected components with more than one file (Tarjan).
function cycles(files: string[], edges: Edge[]): string[][] {
  const next = new Map(files.map((f) => [f, edges.filter((e) => e.from === f).map((e) => e.to)]));
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const out: string[][] = [];
  const visit = (f: string) => {
    index.set(f, index.size);
    low.set(f, index.get(f)!);
    stack.push(f);
    for (const t of next.get(f) ?? []) {
      if (!index.has(t)) {
        visit(t);
        low.set(f, Math.min(low.get(f)!, low.get(t)!));
      } else if (stack.includes(t)) {
        low.set(f, Math.min(low.get(f)!, index.get(t)!));
      }
    }
    if (low.get(f) === index.get(f)) {
      const component: string[] = [];
      let x: string;
      do {
        x = stack.pop()!;
        component.push(x);
      } while (x !== f);
      if (component.length > 1) {
        out.push(component.sort());
      }
    }
  };
  for (const f of files) {
    if (!index.has(f)) {
      visit(f);
    }
  }
  return out;
}

function edgesIn(component: string[], edges: Edge[]): string[] {
  return edges
    .filter((e) => component.includes(e.from) && component.includes(e.to))
    .map((e) => `${e.from} → ${e.to}${e.typeOnly ? ' (type)' : ''}`);
}

function querySites(src: string, file: string): number {
  if (file.startsWith('store/')) {
    return 0;
  }
  return readFileSync(join(src, file), 'utf8').split('.query(').length - 1;
}

// The core tables an owner's SQL may read (docs/architecture/plugins.md, owned storage).
const CONTRACT = ['project', 'branch', 'lineage', 'rev', 'ver', 'job'];

function tablesIn(schema: string): string[] {
  return [...schema.matchAll(/create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?(\w+)/gi)].map((m) =>
    m[1].toLowerCase(),
  );
}

// The SQL text of a store file: a .sql file without its comments, or the string and template literals of a .ts file.
function sqlTextOf(file: string): string {
  const text = readFileSync(file, 'utf8');
  if (file.endsWith('.sql')) {
    return text.replace(/--.*$/gm, '');
  }
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
      out.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return out.join('\n');
}

// Known table names of other owners (and core tables outside the contract) named in this package's store/.
function foreignTables(src: string, schemas: string[]): string[] {
  const ownSchema = join(src, 'store/schema.sql');
  if (!existsSync(ownSchema)) {
    return [];
  }
  const own = tablesIn(readFileSync(ownSchema, 'utf8'));
  const known = new Set(schemas.flatMap((f) => tablesIn(readFileSync(f, 'utf8'))));
  const foreign = [...known].filter((t) => !own.includes(t) && !CONTRACT.includes(t));
  const store = readdirSync(join(src, 'store'), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && /\.(ts|sql)$/.test(f.name))
    .map((f) => join(f.parentPath, f.name));
  return store.flatMap((file) => {
    const words = new Set(sqlTextOf(file).toLowerCase().match(/\w+/g) ?? []);
    return foreign.filter((t) => words.has(t)).map((t) => `${relative(src, file)} ${t}`);
  });
}

const [srcArg, ...flags] = process.argv.slice(2);
const src = resolve(srcArg ?? '.');
const files = sourceFiles(src)
  .map((f) => relative(src, f))
  .sort();
const edges: Edge[] = files.flatMap((from) =>
  importsOf(join(src, from))
    .filter((i) => i.spec.startsWith('.'))
    .map((i) => {
      const target = relative(src, resolve(src, dirname(from), i.spec));
      return { from, to: target.startsWith('..') ? OUTSIDE : target, typeOnly: i.typeOnly };
    }),
);

const valueCycles = cycles(
  files,
  edges.filter((e) => !e.typeOnly),
);
const allCycles = cycles(files, edges);
const upward = edges.filter(isUpward);
const sql = files.map((f) => [f, querySites(src, f)] as const).filter(([, n]) => n > 0);
const sqlTotal = sql.reduce((a, [, n]) => a + n, 0);
const tablesArg = flags[flags.indexOf('--tables') + 1];
const schemas = flags.includes('--tables') ? tablesArg.split(',').map((f) => resolve(f)) : [];
const foreign = foreignTables(src, schemas);

console.log(
  `files ${files.length}, import edges ${edges.length} (type only ${edges.filter((e) => e.typeOnly).length})`,
);
console.log(`value cycles: ${valueCycles.length}`);
for (const c of valueCycles) {
  console.log(
    `  ${edgesIn(
      c,
      edges.filter((e) => !e.typeOnly),
    ).join('; ')}`,
  );
}
console.log(`cycles with type edges: ${allCycles.length}`);
for (const c of allCycles) {
  console.log(`  [${c.join(', ')}]`);
}
console.log(`upward imports: ${upward.length}`);
for (const e of upward) {
  console.log(`  ${e.from} → ${e.to}${e.typeOnly ? ' (type)' : ''}`);
}
console.log(`.query( outside store/: ${sqlTotal}`);
for (const [f, n] of sql) {
  console.log(`  ${f} ${n}`);
}

console.log(`tables of others named in store/: ${foreign.length}`);
for (const f of foreign) {
  console.log(`  ${f}`);
}

const structureFails = flags.includes('--gate') && (allCycles.length > 0 || upward.length > 0);
const sqlFails = flags.includes('--gate-sql') && (sqlTotal > 0 || foreign.length > 0);
if (structureFails || sqlFails) {
  console.log('DEPS GATE FAILED');
  process.exit(1);
}
