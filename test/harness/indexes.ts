// The fixtures of the index tests: a library project, the names and leases of its indexes, and what keeps a build or a
// drop waiting. A held snapshot keeps `create index concurrently` waiting; a lock on `ver` keeps a drop waiting.
import { createHash } from 'node:crypto';
import type { Admin, Project } from '@revisium/engine';
import { engine, q, side } from './db.ts';
import { link, num, obj, str } from '../dsl/schema.ts';

export const books = obj({ title: str, year: num, author: link('authors') });
export const yearSpec = { kind: 'ordered', fields: [{ path: 'year', type: 'number' }] };
// The physical name of an index: a hash of its table uid and its spec (docs/architecture/storage.md).
export const nameOf = (uid: string, spec: object) =>
  `ix_${createHash('md5')
    .update(uid + JSON.stringify(spec))
    .digest('hex')}`;
export const uidOf = async (table: string) =>
  (
    await q(
      `select uid from ver where tbl = '00000000-0000-0000-0000-000000000000' and id = $1 order by seq desc limit 1`,
      [table],
    )
  )[0]?.uid; // undefined until the table is saved
export async function holdSnapshot() {
  const c = await side().connect();
  await c.query('begin isolation level repeatable read');
  await c.query('select 1');
  return async () => (await c.query('commit'), c.release());
}
export async function library(name: string, root?: Admin, rows = 0, schema: object = books): Promise<Project> {
  root ??= await engine();
  await root.createProject(name, { tables: { authors: obj({ name: str }) } });
  const p = await root.project(name);
  await p.put('main', 'authors', 'tolstoy', { name: 'Leo Tolstoy' });
  const { pending } = await p.createTable('main', 'books', schema);
  for (const id of pending ?? []) await p.waitJob(id); // its link index: built before the test holds a snapshot
  for (let i = 0; i < rows; i += 1000)
    await p.putMany(
      'main',
      'books',
      Array.from({ length: 1000 }, (_, k) => ({
        id: `book-${i + k}`,
        data: { title: `Book ${i + k}`, year: 1800 + ((i + k) % 200), author: 'tolstoy' },
      })),
    );
  return p;
}
// A build in `create index concurrently` waits for an older snapshot (its virtualxid lock).
export async function buildWaits() {
  const activity = `select from pg_stat_activity where datname = current_database() and query ilike 'create index concurrently%'`;
  return (await q(`${activity} and wait_event = 'virtualxid'`)).length > 0;
}
// The index names of a table, and how many of them are built and registered.
export async function indexesOf(table: string) {
  const names = (await q('select name from idx where tbl = $1', [await uidOf(table)])).map((r) => r.name as string);
  const built = async () =>
    (await q('select from unnest($1::text[]) n where to_regclass(n) is not null', [names])).length;
  const registered = async () => (await q('select from idx where name = any($1)', [names])).length;
  return { names, built, registered };
}
// A lock on `ver` keeps an index drop waiting until the returned release.
export async function dropsHeld() {
  const reader = await side().connect();
  await reader.query('begin');
  await reader.query('lock table ver in access share mode');
  return async () => (await reader.query('commit'), reader.release());
}
export const dropWaits = async () =>
  (
    await q(
      `select from pg_stat_activity where query ilike 'drop index concurrently%' and datname = current_database() and state = 'active'`,
    )
  ).length > 0;
