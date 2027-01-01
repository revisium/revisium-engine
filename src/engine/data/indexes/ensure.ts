import type pg from 'pg';
import { EngineError, type Path } from '../../foundation/types/index.ts';
import { format } from '../../foundation/schema-model/index.ts';
import type { Scope } from '../../foundation/db/index.ts';
import { keyAt, type Key } from '../../versioning/field-sql/index.ts';
import { noTable, type Schemas } from '../tables/index.ts';
import type { Spec } from './entries.ts';
import { tablesNamed, type NamedTable } from './store/catalog.ts';
import { buildingJobs, byUid, registerIndexes } from './store/registry.ts';

type EnsureRequest = { table: string; path: Path; kind: 'sort' | 'search' };

const POLL_MS = 50;

type WriteTransaction = <T>(fn: (c: pg.PoolClient) => Promise<T>) => Promise<T>;

export async function ensureIndex(
  { db, schemas, writeTransaction }: { db: pg.Pool; schemas: Schemas; writeTransaction: WriteTransaction },
  s: Scope,
  request: EnsureRequest,
) {
  const tables = await tablesNamed(db, s, request.table);
  if (tables.length === 0) {
    throw noTable(request.table);
  }
  // Typed in the schema as the branch that wrote it resolved it; read on the transaction's client, which holds the entries
  // registered so far: another client could wait for one a writer holds while it waits for this transaction.
  const keyOf = async (c: pg.PoolClient, table: NamedTable) => {
    const refs = await schemas.refsAt(c, { branch: table.branch, rev: table.seq });
    return keyIn(schemas.treeOf(table.schema, refs).resolved, request.path);
  };
  // One transaction, so the whole call is one request.
  await writeTransaction(async (c) => {
    for (const table of byUid(tables)) {
      await registerIndexes(c, table.branch, table.uid, [await specFor(request, () => keyOf(c, table))]);
    }
  });
  // No `analyze` here: it deadlocks with a concurrent index build.
  await whileBuilding(
    db,
    tables.map((table) => table.uid),
  );
}

async function specFor(request: EnsureRequest, key: () => Promise<Key>): Promise<Spec> {
  if (request.kind !== 'search') {
    return { kind: 'ordered', fields: [await key()] };
  }
  if (request.path.length === 0) {
    return { kind: 'search', fields: [] };
  }
  return { kind: 'search', fields: [await key()] };
}

function keyIn(schema: object, path: Path): Key {
  const key = keyAt(schema, path);
  if (!key) {
    throw new EngineError('unsupported', `index path: ${format(path)}`);
  }
  return key;
}

async function whileBuilding(db: pg.Pool, uids: string[]): Promise<void> {
  while ((await buildingJobs(db, uids)).length > 0) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
