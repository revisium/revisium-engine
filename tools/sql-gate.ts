// Usage: pnpm exec tsx tools/sql-gate.ts <src dir> [--tables <schema.sql>,…]
// The SQL gate of one package: a `.query(` call (typed or not) outside its store/ folder, and, with --tables (the
// schema files of the core and of every owner of tables), a known table of another owner named in its store/. For a
// package with its own store/schema.sql, the SQL text of its store/ (.sql files, string and template literals of .ts
// files) may name only its own tables and the core's storage contract (CONTRACT). A word match, no SQL parsing. Exit 1
// on any finding.
// The import graph is checked by the module gate (tools/structure.ts, `pnpm run check:structure`).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && f.name.endsWith('.ts'))
    .map((f) => join(f.parentPath, f.name));
}

// Calls of a `query` member (`.query(`, `.query<T>(`, `?.query(`) in a file outside store/.
function querySites(src: string, file: string): number {
  if (file.startsWith('store/')) {
    return 0;
  }
  let n = 0;
  const visit = (node: ts.Node) => {
    const callee = ts.isCallExpression(node) ? node.expression : undefined;
    if (callee && ts.isPropertyAccessExpression(callee) && callee.name.text === 'query') {
      n += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, readFileSync(join(src, file), 'utf8'), ts.ScriptTarget.Latest, true));
  return n;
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
const sql = files.map((f) => [f, querySites(src, f)] as const).filter(([, n]) => n > 0);
const sqlTotal = sql.reduce((a, [, n]) => a + n, 0);
const tablesArg = flags[flags.indexOf('--tables') + 1];
const schemas = flags.includes('--tables') ? tablesArg.split(',').map((f) => resolve(f)) : [];
const foreign = foreignTables(src, schemas);

console.log(`.query( outside store/: ${sqlTotal}`);
for (const [f, n] of sql) {
  console.log(`  ${f} ${n}`);
}
console.log(`tables of others named in store/: ${foreign.length}`);
for (const f of foreign) {
  console.log(`  ${f}`);
}
if (sqlTotal > 0 || foreign.length > 0) {
  console.log('SQL GATE FAILED');
  process.exit(1);
}
