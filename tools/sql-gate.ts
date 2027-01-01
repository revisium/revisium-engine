// Usage: pnpm exec tsx tools/sql-gate.ts                                  (`pnpm run check:sql`: every owner of tables)
//        pnpm exec tsx tools/sql-gate.ts <package dir> <schema.sql | tables.sql>…   (one package)
// The table gate of a package with its own store/schema.sql or store/tables.sql files (at any depth): the SQL text of its
// store/ folders (.sql files without comments, string and template literals of .ts files) names no table of another
// owner from the schema files, and of the core only its storage contract (CONTRACT). A word match, no SQL parsing.
// Without arguments it gates each owner of tables, the base (src/engine), each plugin (src/extensions/plugins/*) and the
// audit module (src/extensions/audit), against the schema files of all of them. Exit 1 on any finding.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const CONTRACT = ['project', 'branch', 'lineage', 'rev', 'ver', 'job']; // docs/architecture/owned-storage.md
const tablesIn = (file: string) =>
  [...readFileSync(file, 'utf8').matchAll(/create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?(\w+)/gi)].map(
    (m) => m[1].toLowerCase(),
  );
const wordsOf = (text: string) => new Set(text.toLowerCase().match(/\w+/g));
function words(file: string): Set<string> {
  const text = readFileSync(file, 'utf8');
  if (file.endsWith('.sql')) return wordsOf(text.replace(/--.*$/gm, ''));
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteralLike(n) || ts.isTemplateLiteralToken(n)) out.push(n.text);
    ts.forEachChild(n, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return wordsOf(out.join('\n'));
}

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const schemaFiles = (dir: string) =>
  readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => /(^|\/)store\/(schema|tables)\.sql$/.test(f))
    .map((f) => join(dir, f));

function findings(dir: string, schemas: string[]): string[] {
  const ownSchemas = schemaFiles(dir);
  if (!ownSchemas.length) return [];
  const store = readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => /(^|\/)store\/.+\.(ts|sql)$/.test(f));
  const own = ownSchemas.flatMap(tablesIn);
  const foreign = schemas.flatMap(tablesIn).filter((t) => !own.includes(t) && !CONTRACT.includes(t));
  return store.flatMap((f) =>
    [...words(join(dir, f))].filter((w) => foreign.includes(w)).map((t) => `${relative(ROOT, join(dir, f))} ${t}`),
  );
}

function everyOwner(): string[] {
  const plugins = readdirSync(join(ROOT, 'src/extensions/plugins'), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => `src/extensions/plugins/${d.name}`);
  const owners = ['src/engine', ...plugins, 'src/extensions/audit'].map((d) => join(ROOT, d));
  const schemas = owners.flatMap(schemaFiles);
  return owners.flatMap((dir) => findings(dir, schemas));
}

const [dir, ...schemas] = process.argv.slice(2);
const found = dir ? findings(dir, schemas) : everyOwner();
for (const f of found) console.log(`table of another owner: ${f}`);
process.exit(found.length ? 1 : 0);
