// Usage: pnpm exec tsx tools/sql-gate.ts <package dir> <schema.sql>…
// The table gate of one package with its own store/schema.sql: the SQL text of its store/ (.sql files without comments,
// string and template literals of .ts files) names no table of another owner from the given schema files, and of the
// core only its storage contract (CONTRACT). A word match, no SQL parsing. Exit 1 on any finding.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const CONTRACT = ['project', 'branch', 'lineage', 'rev', 'ver', 'job']; // docs/architecture/plugins.md, owned storage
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

const [dir, ...schemas] = process.argv.slice(2);
const store = join(dir, 'store');
if (!existsSync(join(store, 'schema.sql'))) process.exit(0);
const own = tablesIn(join(store, 'schema.sql'));
const foreign = schemas.flatMap(tablesIn).filter((t) => !own.includes(t) && !CONTRACT.includes(t));
const found = readdirSync(store, { recursive: true })
  .map((f) => join(store, String(f)))
  .filter((f) => /\.(ts|sql)$/.test(f))
  .flatMap((f) => [...words(f)].filter((w) => foreign.includes(w)).map((t) => `${f} ${t}`));
for (const f of found) console.log(`table of another owner: ${f}`);
process.exit(found.length ? 1 : 0);
