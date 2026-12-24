// Usage: node tools/copy-sql.mjs   — after `tsc -p tsconfig.build.json`: copies every .sql file of src/ to the same
// place in dist/. tsc does not emit them, and the code reads them at module load (`new URL('./schema.sql', import.meta.url)`).
import { cpSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const src = join(root, 'src');
const files = readdirSync(src, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && f.name.endsWith('.sql'))
  .map((f) => relative(src, join(f.parentPath, f.name)));
for (const f of files) cpSync(join(src, f), join(root, 'dist', f));
console.log(`copy-sql: ${files.length} files: ${files.join(', ')}`);
